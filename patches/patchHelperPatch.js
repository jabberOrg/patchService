// Development helper: exposes console utilities for inspecting live
// component instances and locating patch targets.
//
// Usage:
//   1. Load this patch alongside the patch you are debugging.
//   2. In DevTools, run one of:
//      window.patchHelper.inspectComponent("ep-grid")
//      window.patchHelper.findMethod("ep-grid", "getRestrictedColumns")
//      window.patchHelper.findPath("ep-grid", "getRestrictedColumns")
//
//   inspectComponent prints the most recent captured instance and its keys.
//   findMethod scans the captured instance (and _internalComponent,
//   gridBindingDirective) for any object that exposes the named method.
//   findPath attempts to build a dot-path to the object with the method.

(function () {
  "use strict";

  const captured = new Map();

  function record(hostInstance) {
    try {
      const selector = hostInstance.constructor?.ɵcmp?.selectors?.[0]?.[0];

      if (!selector) {
        return;
      }

      captured.set(selector, hostInstance);
    }
    catch {}
  }

  function getByPath(obj, path) {
    return path.split(".").reduce((value, key) => value?.[key], obj);
  }

  function isSafeObject(value) {
    if (!value || typeof value !== "object") {
      return false;
    }

    // Avoid DOM nodes and cross-origin Window objects.
    if (value.nodeType || value === window || value.window === value) {
      return false;
    }

    try {
      Object.getPrototypeOf(value);
      return true;
    }
    catch {
      return false;
    }
  }

  function* walk(obj, prefix = "", seen = new WeakSet()) {
    if (!obj || typeof obj !== "object") {
      return;
    }

    if (seen.has(obj)) {
      return;
    }

    seen.add(obj);

    for (const key of Object.keys(obj)) {
      const path = prefix ? `${prefix}.${key}` : key;
      let value;

      try {
        value = obj[key];
      }
      catch {
        continue;
      }

      yield { path, value };

      if (isSafeObject(value)) {
        yield* walk(value, path, seen);
      }
    }
  }

  function inspectComponent(selector) {
    const instance = captured.get(selector);

    if (!instance) {
      console.warn(`patchHelper: no captured instance for ${selector}`);
      return;
    }

    console.log(`patchHelper: instance for ${selector}`, instance);
    console.log("keys:", Object.keys(instance));
  }

  function findMethod(selector, methodName) {
    const instance = captured.get(selector);

    if (!instance) {
      console.warn(`patchHelper: no captured instance for ${selector}`);
      return;
    }

    console.log(`patchHelper: searching for method ${methodName} on ${selector}`);

    for (const { path, value } of walk(instance)) {
      if (value && typeof value[methodName] === "function") {
        console.log(`  found ${methodName} at ${path}`);
      }
    }
  }

  function findPath(selector, methodName) {
    const instance = captured.get(selector);

    if (!instance) {
      console.warn(`patchHelper: no captured instance for ${selector}`);
      return;
    }

    for (const { path, value } of walk(instance)) {
      if (value && typeof value[methodName] === "function") {
        console.log(`patchHelper: path to ${methodName}: ${path}`);
        return path;
      }
    }

    console.warn(`patchHelper: ${methodName} not found on ${selector}`);
    return null;
  }

  patchService({
    patchName: "patchHelper",
    serviceName: "EpEventService",
    methodName: "broadcast",
    before(instance, args) {
      const [eventType, payload] = args;

      if (eventType !== "EP_EVENT_COMPONENT_LIFE_CYCLE") {
        return;
      }

      if (!payload || !payload.component) {
        return;
      }

      record(payload.component);
    }
  });

  window.patchHelper = {
    inspectComponent,
    findMethod,
    findPath,
    getLastInstance(selector) {
      return captured.get(selector);
    }
  };

  console.log("[patchHelper] loaded. Try window.patchHelper.findPath('ep-grid','getRestrictedColumns')");
})();
