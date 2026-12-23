// patchService core: finds Kinetic classes through webpack and wraps their
// prototype methods with before/after/once/override hooks.
//
// Globals: patchService, patchComponent, installMethodPatch, findExportedClass,
// findInstance, findService, getModSys, getService, registerComponent,
// registerEventAction, patchRegistry.
//
// Since 0.6.0: when a class is not exported (it sits in a scope-hoisted
// module that exports nothing, as KhpNotificationsService does in UI
// 15.0.78), patchService() called with `match` or `alternateMatch` takes the
// running instance from Angular's injectors instead, and waits for it if it
// does not exist yet. See findInstance().
//
// Loading this file twice is a no-op, so the registry and installed wrappers
// survive. Changing the core itself needs a page reload.
(function () {
  "use strict";

  const VERSION = "0.6.0";

  if (window.patchRegistry?.version === VERSION) {
    return;
  }

  if (window.patchRegistry) {
    console.warn(
      "patchService: replacing an older registry; patches it installed stay in place until the page reloads"
    );
  }

  // prototype -> Map(methodName -> slot). One slot owns the single wrapper on
  // a method; every patch on that method is a participant in the slot.
  const slots = new WeakMap();

  // Prefix of the empty chunk whose only job is to hand us webpack's require.
  // Webpack runs a chunk's callback only when the chunk id is new to it, so
  // every probe needs an id of its own (a second core on the same page, or a
  // core pasted in the console after the loader ran, would otherwise get
  // nothing back).
  const PROBE_CHUNK_PREFIX = "__patch_service_probe__";

  // Webpack runtime state and the class index built from it. See
  // docs/plan-runtimeDiscoveryCache.md.
  const runtime = {
    // webpack's require function, once found.
    require: null,

    // The chunk array `require` came from, and its global name.
    chunkKey: null,
    chunks: null,

    // chunks.length when the index was last extended. Webpack appends every
    // chunk it loads to that array, so a different length means new modules.
    indexedLength: -1,

    // moduleId -> class descriptors found in that module's exports.
    modules: new Map(),

    stats: { extensions: 0, modulesScanned: 0, lookups: 0 },

    // Drops the index; the next lookup rebuilds it from every module.
    reset() {
      this.modules.clear();
      this.indexedLength = -1;
    }
  };

  const registry = {
    version: VERSION,

    // The Kinetic UI build this page runs (e.g. "15.0.78-hotfix.8"). Files on
    // the server are stored per UI version.
    uiVersion: window.UXPVersion || null,

    patches: {},
    fixes: {},

    // patchName -> a patchService() call still waiting for a running instance
    // (status "pending"). Not in list(), so the loader and the boot line show
    // only what is installed. unpatch(name) cancels one.
    pending: {},
    runtime,
    objectManager: null,

    // Kept for code written against 0.4.0; the value lives in runtime.require.
    get webpackRequire() {
      return runtime.require;
    },

    set webpackRequire(value) {
      runtime.require = value || null;
    },

    // Set by patchLoader while it evaluates a file, so each entry records
    // which file installed it.
    currentSource: null,

    get(name) {
      return this.patches[name];
    },

    list() {
      return Object.keys(this.patches);
    },

    // Registers something that is not a method patch (component, event
    // action, ...) so it shows in list() and unpatch() can dispose it.
    register(name, entry) {
      this.unpatch(name);

      this.patches[name] = {
        patchName: name,
        kind: "resource",
        source: this.currentSource,
        enabled: true,
        installedAt: new Date().toISOString(),
        ...entry
      };

      return this.patches[name];
    },

    unpatch(name) {
      const waiting = this.pending[name];

      if (waiting) {
        clearTimeout(waiting.timer);
        delete this.pending[name];
      }

      const entry = this.patches[name];

      if (!entry) {
        return !!waiting;
      }

      delete this.patches[name];
      delete this.fixes[name];

      if (entry.kind === "method") {
        removeFromSlot(entry);
      }
      else {
        try {
          entry.dispose?.();
        }
        catch (e) {
          console.error(`[${name}] dispose failed`, e);
        }
      }

      // patchComponent() links the patch it eventually installs to its
      // capture hook - remove both so the watcher can't reinstall it.
      if (entry.captureName) {
        this.unpatch(entry.captureName);
      }

      console.log(`unpatched ${name}`);

      return true;
    }
  };

  window.patchRegistry = registry;

  // Returns webpack's require function ("module system"), or null.
  //
  // Only globals named webpackChunk* are tried, and only arrays whose push a
  // webpack runtime has already replaced: pushing a probe into any other
  // array would be a side effect on someone else's data.
  function getModSys() {
    if (runtime.require) {
      return runtime.require;
    }

    const keys = Object.keys(window).filter(key => key.startsWith("webpackChunk"));
    const preferred = keys.indexOf("webpackChunkhomepage");

    if (preferred > 0) {
      keys.unshift(keys.splice(preferred, 1)[0]);
    }

    for (const key of keys) {
      let chunks;

      try {
        chunks = window[key];
      }
      catch {
        continue;
      }

      if (!Array.isArray(chunks) || chunks.push === Array.prototype.push) {
        continue;
      }

      try {
        chunks.push([
          [`${PROBE_CHUNK_PREFIX}${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`],
          {},
          req => {
            if (!runtime.require && typeof req === "function" && req.m && typeof req.m === "object") {
              runtime.require = req;
              runtime.chunkKey = key;
              runtime.chunks = chunks;
            }
          }
        ]);
      }
      catch {
        continue;
      }

      if (runtime.require) {
        break;
      }
    }

    return runtime.require;
  }

  // Evaluates one module and returns a descriptor for every export that has
  // a prototype. Returns null if the module throws, so it is tried again the
  // next time the index is extended.
  function indexModule(req, id) {
    let exp;

    try {
      exp = req(id);
    }
    catch {
      return null;
    }

    const found = [];

    if (!exp || (typeof exp !== "object" && typeof exp !== "function")) {
      return found;
    }

    if (Object.prototype.toString.call(exp) === "[object Window]") {
      return found;
    }

    try {
      for (const key in exp) {
        let C;

        try {
          C = exp[key];
        }
        catch {
          continue;
        }

        const P = C?.prototype;

        if (!P || (typeof P !== "object" && typeof P !== "function")) {
          continue;
        }

        found.push({
          classCtor: C,
          prototype: P,
          // Filled in by objectNameOf() the first time a lookup needs it.
          objectName: undefined,
          moduleExports: exp,
          moduleId: id,
          exportKey: key
        });
      }
    }
    catch {
    }

    return found;
  }

  // Indexes the modules that are not indexed yet. Does nothing unless a chunk
  // has been pushed since the last call.
  function extendIndex(req, ids) {
    const generation = runtime.chunks ? runtime.chunks.length : ids.length;

    if (generation === runtime.indexedLength) {
      return;
    }

    for (const id of ids) {
      if (runtime.modules.has(id)) {
        continue;
      }

      const found = indexModule(req, id);

      runtime.stats.modulesScanned++;

      if (found) {
        runtime.modules.set(id, found);
      }
    }

    runtime.stats.extensions++;
    runtime.indexedLength = generation;
  }

  // getDefaultModel().objectName of a class, read once and kept.
  function objectNameOf(descriptor) {
    if (descriptor.objectName === undefined) {
      const P = descriptor.prototype;
      let objectName = "";

      try {
        if (typeof P.getDefaultModel === "function") {
          objectName = ((P.getDefaultModel.call({}) || {}).objectName) || "";
        }
      }
      catch {
      }

      descriptor.objectName = objectName;
    }

    return descriptor.objectName;
  }

  function runHook(entry, hookName, self, hookArgs) {
    try {
      entry[hookName]?.apply(self, hookArgs);
    }
    catch (e) {
      console.error(`[${entry.patchName}] ${hookName} hook failed`, e);
    }
  }

  // Runs every enabled participant of a slot around one call:
  // once/before in order, overrides nested (lowest order outermost) around
  // the original, then after in reverse order.
  function dispatch(slot, self, args) {
    const active = slot.participants.filter(entry => entry.enabled);

    if (!active.length) {
      return slot.original.apply(self, args);
    }

    for (const entry of active) {
      if (!entry.onceRan) {
        entry.onceRan = true;
        entry.instance = self;
        runHook(entry, "once", self, [self, args]);
      }

      runHook(entry, "before", self, [self, args]);
    }

    function invoke(index, callArgs) {
      while (index < active.length && typeof active[index].override !== "function") {
        index++;
      }

      if (index >= active.length) {
        return slot.original.apply(self, callArgs);
      }

      return active[index].override.call(
        self,
        (...nextArgs) => invoke(index + 1, nextArgs),
        self,
        callArgs
      );
    }

    const result = invoke(0, args);

    for (let i = active.length - 1; i >= 0; i--) {
      runHook(active[i], "after", self, [self, args, result]);
    }

    return result;
  }

  function removeFromSlot(entry) {
    const methods = slots.get(entry.prototype);
    const slot = methods?.get(entry.methodName);

    if (!slot) {
      return;
    }

    slot.participants = slot.participants.filter(other => other !== entry);

    if (slot.participants.length) {
      return;
    }

    // Last participant gone: put the method back exactly as it was found.
    if (entry.prototype[entry.methodName] === slot.wrapper) {
      if (slot.hadOwn) {
        entry.prototype[entry.methodName] = slot.original;
      }
      else {
        delete entry.prototype[entry.methodName];
      }
    }

    methods.delete(entry.methodName);
  }

  // Adds a patch to P[methodName] and registers it for list()/unpatch().
  // Installing a patchName that already exists replaces the old one.
  function installMethodPatch(P, methodName, {
    patchName,
    serviceName,
    before,
    after,
    once,
    override,
    order = 0,
    fixDescription,
    moduleId = null,
    exportKey = null,
    source = registry.currentSource
  }) {
    registry.unpatch(patchName);

    let methods = slots.get(P);

    if (!methods) {
      methods = new Map();
      slots.set(P, methods);
    }

    let slot = methods.get(methodName);

    if (!slot) {
      slot = {
        prototype: P,
        methodName,
        original: P[methodName],
        hadOwn: Object.prototype.hasOwnProperty.call(P, methodName),
        participants: [],
        wrapper: null
      };

      slot.wrapper = function (...args) {
        return dispatch(slot, this, args);
      };

      P[methodName] = slot.wrapper;
      methods.set(methodName, slot);
    }

    const entry = {
      patchName,
      kind: "method",
      serviceName,
      methodName,
      prototype: P,
      original: slot.original,
      before,
      after,
      once,
      override,
      order,
      source,
      // Where the class was found; null when it is not a webpack export.
      moduleId,
      exportKey,
      instance: null,
      enabled: true,
      onceRan: false,
      installedAt: new Date().toISOString()
    };

    slot.participants.push(entry);
    // Array.prototype.sort is stable: equal orders keep install order.
    slot.participants.sort((a, b) => a.order - b.order);

    registry.patches[patchName] = entry;

    if (fixDescription) {
      registry.fixes[patchName] = {
        description: fixDescription
      };
    }

    return true;
  }

  // Searches the exports of every webpack module for a class whose prototype
  // has `methodName`, optionally narrowed by `serviceName`
  // (getDefaultModel().objectName), `match`, and/or `alternateMatch`. Returns
  // the first match's descriptor, or null. Modules are searched in the key
  // order of webpack's module table.
  //
  // The modules are walked once and remembered (runtime.modules); later calls
  // only test the remembered classes, and walk whatever a new chunk added.
  // `methodName` may be omitted to find a class by `serviceName` alone.
  function findExportedClass({ serviceName, methodName, match, alternateMatch }) {
    const req = getModSys();

    if (!req?.m) {
      console.error("webpack require not found");
      return null;
    }

    const ids = Object.keys(req.m);

    extendIndex(req, ids);
    runtime.stats.lookups++;

    for (const id of ids) {
      const descriptors = runtime.modules.get(id);

      if (!descriptors) {
        continue;
      }

      for (const descriptor of descriptors) {
        if (methodName !== undefined) {
          let hasMethod = false;

          try {
            hasMethod = typeof descriptor.prototype[methodName] === "function";
          }
          catch {
          }

          if (!hasMethod) {
            continue;
          }
        }

        objectNameOf(descriptor);

        // A copy, so a caller or predicate cannot alter the index.
        const candidate = { ...descriptor };

        const isPriorityTarget = !serviceName || candidate.objectName === serviceName;

        if (!isPriorityTarget) {
          if (typeof alternateMatch !== "function") {
            continue;
          }

          let alternateMatched = false;

          try {
            alternateMatched = !!alternateMatch(candidate);
          }
          catch {
            continue;
          }

          if (!alternateMatched) {
            continue;
          }
        }

        if (typeof match === "function") {
          let matched = false;

          try {
            matched = !!match(candidate);
          }
          catch {
            continue;
          }

          if (!matched) {
            continue;
          }
        }

        return candidate;
      }
    }

    return null;
  }

  // The class whose getDefaultModel().objectName is `serviceName`. Pass
  // `methodName` to also require that method on its prototype.
  function findService(serviceName, methodName) {
    return findExportedClass({ serviceName, methodName });
  }

  // Kinetic's object manager (the class with getServiceByName and a static
  // `current`), remembered in registry.objectManager. Null until it exists.
  function getObjectManager() {
    if (!registry.objectManager) {
      const found = findExportedClass({
        methodName: "getServiceByName",
        match: ({ classCtor }) => !!(classCtor.current || classCtor._current)
      });

      registry.objectManager = found
        ? (found.classCtor.current || found.classCtor._current)
        : null;
    }

    return registry.objectManager;
  }

  // The tests findExportedClass() applies to one export, applied to a
  // candidate { prototype, classCtor, objectName }. Never throws.
  function candidateMatches(candidate, { serviceName, methodName, match, alternateMatch }) {
    try {
      if (methodName !== undefined && typeof candidate.prototype[methodName] !== "function") {
        return false;
      }
    }
    catch {
      return false;
    }

    objectNameOf(candidate);

    if (serviceName && candidate.objectName !== serviceName) {
      if (typeof alternateMatch !== "function") {
        return false;
      }

      try {
        if (!alternateMatch(candidate)) {
          return false;
        }
      }
      catch {
        return false;
      }
    }

    if (typeof match === "function") {
      try {
        if (!match(candidate)) {
          return false;
        }
      }
      catch {
        return false;
      }
    }

    return true;
  }

  // Searches the running services in Angular's injectors. Services of the
  // object manager hold the root injector (an R3Injector) as _injector; its
  // `records` map every DI token to { value }, the live instance. Every
  // distinct injector is searched, with its parents up to 5 levels.
  // Returns { instance, prototype, via: "injector" } or null; never throws.
  function findInstanceRecord(options) {
    try {
      if (!getModSys()?.m) {
        return null;
      }

      const services = getObjectManager()?._services;

      if (!services || typeof services !== "object") {
        return null;
      }

      const seen = new Set();

      for (const key of Object.keys(services)) {
        let injector;

        try {
          injector = services[key]?._injector;
        }
        catch {
          continue;
        }

        for (let depth = 0; injector && depth < 5 && !seen.has(injector); depth++) {
          seen.add(injector);

          let records = null;

          try {
            records = injector.records;
          }
          catch {
          }

          if (records instanceof Map) {
            for (const record of records.values()) {
              let value;
              let candidate;

              try {
                value = record?.value;

                if (!value || typeof value !== "object") {
                  continue;
                }

                candidate = {
                  prototype: Object.getPrototypeOf(value),
                  classCtor: value.constructor,
                  objectName: undefined
                };
              }
              catch {
                continue;
              }

              if (candidate.prototype && candidateMatches(candidate, options)) {
                return { instance: value, prototype: candidate.prototype, via: "injector" };
              }
            }
          }

          try {
            injector = injector.parent;
          }
          catch {
            injector = null;
          }
        }
      }
    }
    catch {
    }

    return null;
  }

  // The running instance of a class that matches the same options as
  // findExportedClass(), taken from Angular's injectors, or null. Meant for
  // classes that are not exported. Never throws and patches nothing.
  function findInstance({ serviceName, methodName, match, alternateMatch } = {}) {
    return findInstanceRecord({ serviceName, methodName, match, alternateMatch })?.instance ?? null;
  }

  // patchService() for a class that is not exported: installs on the running
  // instance's prototype now and returns true, or waits for the instance and
  // returns "pending".
  function patchViaInjector(options, hooks, { pollIntervalMs, pollAttempts, source }) {
    const { patchName, serviceName, methodName } = options;

    function install(found) {
      // installMethodPatch() unpatches patchName first, which also cancels a
      // pending retry of it.
      installMethodPatch(found.prototype, methodName, { ...hooks, source });

      registry.patches[patchName].via = found.via;

      console.log(
        `patched ${serviceName}.${methodName} (${patchName}) via injector`
      );
    }

    // A file the loader has since unloaded, or that failed, must not install.
    function sourceGone() {
      if (!source || typeof window.patchLoader?.status !== "function") {
        return false;
      }

      try {
        const row = window.patchLoader.status().find(item => item.name === source);

        return !row || (row.status !== "loaded" && row.status !== "stale");
      }
      catch {
        return false;
      }
    }

    const found = findInstanceRecord(options);

    if (found) {
      install(found);
      return true;
    }

    // Replaces whatever this patchName installed or was waiting for.
    registry.unpatch(patchName);

    const waiting = {
      patchName,
      serviceName,
      methodName,
      status: "pending",
      source,
      attempts: 0,
      timer: null,
      since: new Date().toISOString()
    };

    function retry() {
      if (registry.pending[patchName] !== waiting) {
        return;
      }

      waiting.attempts++;

      if (sourceGone()) {
        delete registry.pending[patchName];
        return;
      }

      const later = findInstanceRecord(options);

      if (later) {
        install(later);
        return;
      }

      if (waiting.attempts >= pollAttempts) {
        delete registry.pending[patchName];
        console.error(
          `${serviceName} not found (no export, no instance after ${Math.round(pollAttempts * pollIntervalMs / 1000)} s)`
        );
        return;
      }

      waiting.timer = setTimeout(retry, pollIntervalMs);
    }

    registry.pending[patchName] = waiting;
    waiting.timer = setTimeout(retry, pollIntervalMs);

    console.log(
      `waiting for ${serviceName}.${methodName} (${patchName}): not exported, looking for a running instance`
    );

    return "pending";
  }

  // Returns true when installed and false when the class is not found. A
  // class that is not exported is looked for as a running instance, but
  // only when `match` or `alternateMatch` is given: then the result is true,
  // or "pending" while the instance is waited for (every `pollIntervalMs`,
  // `pollAttempts` times).
  function patchService({
    patchName,
    serviceName,
    methodName,
    before,
    after,
    once,
    override,
    order,
    match,
    alternateMatch,
    fixDescription,
    pollIntervalMs = 1000,
    pollAttempts = 60
  }) {
    // A deferred install runs after the loader has finished evaluating the
    // file, so remember now which file asked for it.
    const source = registry.currentSource;

    const found = findExportedClass({ serviceName, methodName, match, alternateMatch });

    if (!found && (typeof match === "function" || typeof alternateMatch === "function")) {
      return patchViaInjector(
        { patchName, serviceName, methodName, match, alternateMatch },
        { patchName, serviceName, before, after, once, override, order, fixDescription },
        { pollIntervalMs, pollAttempts, source }
      );
    }

    if (!found) {
      console.error(`${serviceName} not found`);
      return false;
    }

    installMethodPatch(found.prototype, methodName, {
      patchName,
      serviceName,
      before,
      after,
      once,
      override,
      order,
      fixDescription,
      moduleId: found.moduleId,
      exportKey: found.exportKey
    });

    console.log(
      `patched ${serviceName}.${methodName} (${patchName})`
    );

    return true;
  }

  function getByPath(obj, path) {
    return path.split(".").reduce((value, key) => value?.[key], obj);
  }

  // For targets that are never exported (e.g. classes only ever `new`'d
  // internally): get hold of a live "host" instance, read the target off it
  // with `getTarget(hostInstance)` (or the dot-path `path`), and install the
  // real patch on `Object.getPrototypeOf(target)`.
  //
  // Two ways to find the host:
  // - `component`: an Angular selector (e.g. "ep-grid"). Instances are caught
  //   on the global EP_EVENT_COMPONENT_LIFE_CYCLE event bus when the
  //   `hostMethodName` lifecycle event fires (default "ngAfterViewInit").
  //   One attempt per event.
  // - `hostServiceName`/`hostMatch` + `hostMethodName`: an exported class found
  //   the same way as patchService(). Each call of the host method tries the
  //   capture and retries via setTimeout (`pollAttempts` x `pollIntervalMs`)
  //   to ride out targets that resolve asynchronously.
  function patchComponent({
    patchName,
    hostServiceName,
    hostMethodName,
    hostMatch,
    component,
    getTarget,
    path,
    methodName,
    before,
    after,
    once,
    override,
    order,
    fixDescription,
    pollIntervalMs = 200,
    pollAttempts = 20
  }) {
    const resolvedGetTarget = getTarget ||
      (path && (hostInstance => getByPath(hostInstance, path)));

    if (!component && !hostMatch) {
      console.error(`${patchName}: hostMatch or component is required`);
      return false;
    }

    if (!resolvedGetTarget) {
      console.error(`${patchName}: getTarget or path is required`);
      return false;
    }

    const captureName = `${patchName}__capture`;

    // The real patch is installed later, outside the loader's evaluation of
    // the file, so remember now which file asked for it.
    const source = registry.currentSource;

    // Replace any previous install of this patch (cascades to its capture).
    registry.unpatch(patchName);
    registry.unpatch(captureName);

    // Returns true when there is nothing left to do.
    function tryCapture(hostInstance, attemptsLeft) {
      // Already installed, or the capture hook was unpatched: stop.
      if (registry.patches[patchName] || !registry.patches[captureName]) {
        return true;
      }

      let target;

      try {
        target = resolvedGetTarget(hostInstance);
      }
      catch {
        target = null;
      }

      const targetProto = target && Object.getPrototypeOf(target);

      if (targetProto && typeof targetProto[methodName] === "function") {
        installMethodPatch(targetProto, methodName, {
          patchName,
          before,
          after,
          once,
          override,
          order,
          fixDescription,
          source
        });

        registry.patches[patchName].captureName = captureName;

        // One instance is enough: the prototype is patched for all of them.
        registry.patches[captureName].enabled = false;

        console.log(`patched ${methodName} via ${patchName} (component capture)`);

        return true;
      }

      if (attemptsLeft > 0) {
        setTimeout(() => tryCapture(hostInstance, attemptsLeft - 1), pollIntervalMs);
      }
      else if (!component) {
        console.log(`[${patchName}] capture failed after retries`);
      }

      return false;
    }

    if (component) {
      const eventName = hostMethodName || "ngAfterViewInit";

      const watching = patchService({
        patchName: captureName,
        serviceName: "EpEventService",
        methodName: "broadcast",
        before(instance, args) {
          const [eventType, payload] = args;

          if (eventType !== "EP_EVENT_COMPONENT_LIFE_CYCLE") {
            return;
          }

          if (!payload?.component || payload.eventName !== eventName) {
            return;
          }

          const selector = payload.component.constructor?.ɵcmp?.selectors?.[0]?.[0];

          if (selector === component) {
            tryCapture(payload.component, 0);
          }
        }
      });

      if (!watching) {
        console.error(
          `${patchName}: could not subscribe to component lifecycle event bus`
        );

        return false;
      }

      console.log(`watching lifecycle event ${eventName} for ${patchName} capture`);

      return true;
    }

    const found = findExportedClass({
      serviceName: hostServiceName,
      methodName: hostMethodName,
      alternateMatch: hostMatch
    });

    if (!found) {
      console.error(`${patchName}: host not found`);
      return false;
    }

    installMethodPatch(found.prototype, hostMethodName, {
      patchName: captureName,
      after(hostInstance) {
        tryCapture(hostInstance, pollAttempts);
      }
    });

    console.log(`watching ${hostMethodName} for ${patchName} capture`);

    return true;
  }

  // Returns a live Kinetic service by its objectName (e.g. "EpEventService"),
  // using the framework's own object manager. Null until the app has created it.
  function getService(name) {
    return getObjectManager()?.getServiceByName(name) ?? null;
  }

  // EXPERIMENTAL - not yet exercised against a live Kinetic session.
  // Registers a custom component with Kinetic's component registry, the same
  // call the framework uses for "ep-button" etc.
  // `properties` is the App Studio descriptor ({ displayName, properties, ... }),
  // `component` is the compiled Angular component class.
  function registerComponent({ name, selector, properties, component }) {
    const registrySvc = getService("EpComponentPropertyRegistryService");

    if (typeof registrySvc?.registerComponent !== "function") {
      console.error(`registerComponent(${selector}): component registry not found`);
      return false;
    }

    registrySvc.registerComponent(selector, properties, component);

    registry.register(name || `component:${selector}`, {
      kind: "component",
      selector,
      dispose() {
        const factory = getService("EpComponentFactoryService");

        if (factory?._components) {
          delete factory._components[selector];
        }
      }
    });

    console.log(`registered component ${selector}`);

    return true;
  }

  // EXPERIMENTAL - not yet exercised against a live Kinetic session.
  // Registers an event action (an object with `id` and `execute`, normally an
  // instance of Kinetic's event action base class) with EpPluginEventService.
  // Reusing a built-in id replaces that action; unpatching restores it.
  function registerEventAction({ name, action }) {
    const events = getService("EpPluginEventService");

    if (typeof events?.add !== "function" || !action?.id) {
      console.error("registerEventAction: EpPluginEventService or action.id missing");
      return false;
    }

    const previous = events.get(action.id);

    events.add(action);

    registry.register(name || `action:${action.id}`, {
      kind: "eventAction",
      actionId: action.id,
      dispose() {
        if (previous) {
          events.add(previous);
        }
        else if (events._pluginEventModels) {
          delete events._pluginEventModels[action.id];
        }
      }
    });

    console.log(`registered event action ${action.id}`);

    return true;
  }

  patchService.version = VERSION;

  Object.assign(window, {
    patchService,
    patchComponent,
    installMethodPatch,
    findExportedClass,
    findInstance,
    findService,
    getModSys,
    getService,
    registerComponent,
    registerEventAction
  });
})();
