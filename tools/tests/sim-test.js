// Runs the core (and the loader) against a simulated browser and webpack
// runtime. No Kinetic needed.
//
//   node tools/tests/sim-test.js
//
// Covers runtime discovery, the class index, patch metadata, the method
// slots, and that every file in patches/ still evaluates. Exits 1 on the
// first failed check. What it cannot show is behaviour against real Kinetic
// classes; that is tested in a real tenant.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..", "..");
let checks = 0;

function check(condition, label) {
  checks++;

  if (!condition) {
    console.error(`FAIL  ${label}`);
    process.exit(1);
  }

  console.log(`ok    ${label}`);
}

// A page: `window` is the global object, console output is collected.
function makePage() {
  const lines = [];
  const log = level => (...args) => lines.push(`${level}: ${args.map(String).join(" ")}`);
  const sandbox = {
    console: { log: log("log"), warn: log("warn"), error: log("error") },
    setTimeout,
    Promise,
    TextEncoder,
    TextDecoder,
    atob,
    btoa
  };

  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.document = {
    head: { appendChild() {} },
    createElement: () => ({ setAttribute() {}, remove() {} })
  };

  vm.createContext(sandbox);

  return { window: sandbox, lines };
}

function run(page, file) {
  vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), page.window, { filename: file });
}

// The part of a webpack 5 runtime the core depends on: a module table
// (require.m), a chunk array whose push registers modules and calls the
// chunk's runtime callback (both only when the chunk id is new, as webpack
// does) and then appends the chunk to the array.
function makeWebpack(page, key, factories) {
  const cache = {};
  const evaluations = {};

  function require(id) {
    if (cache[id]) {
      return cache[id].exports;
    }

    const module = cache[id] = { exports: {} };

    evaluations[id] = (evaluations[id] || 0) + 1;

    try {
      require.m[id](module, module.exports, require);
    }
    catch (e) {
      delete cache[id];
      throw e;
    }

    return module.exports;
  }

  require.m = { ...factories };

  const chunks = page.window[key] = page.window[key] || [];

  const installed = {};

  const callback = (parentPush, data) => {
    const [chunkIds, moreModules, runtime] = data;

    if (chunkIds.some(id => installed[id] !== 0)) {
      Object.assign(require.m, moreModules);

      if (runtime) {
        runtime(require);
      }
    }

    chunkIds.forEach(id => {
      installed[id] = 0;
    });

    if (parentPush) {
      parentPush(data);
    }
  };

  chunks.forEach(callback.bind(null, 0));
  chunks.push = callback.bind(null, chunks.push.bind(chunks));

  return { require, chunks, evaluations };
}

function service(objectName, methods) {
  class Service {
    getDefaultModel() {
      return { objectName };
    }
  }

  Object.assign(Service.prototype, methods);

  return Service;
}

const exportsOf = classes => (module, exports) => Object.assign(exports, classes);

function standardModules(calls) {
  return {
    10: exportsOf({ helper: () => 1, text: "not a class" }),
    20: exportsOf({
      Ev: service("EpEventService", {
        broadcast(type) {
          calls.push(`broadcast:${type}`);
          return `sent:${type}`;
        }
      })
    }),
    30: exportsOf({
      Other: service("OtherService", { broadcast() {}, save() {} }),
      Plain: class Plain { save() {} }
    }),
    40: () => {
      throw new Error("module 40 always throws");
    }
  };
}

// ---------------------------------------------------------------- discovery
{
  const page = makePage();
  const calls = [];

  // Arrays that are not webpack's must never be touched.
  page.window.dataLayer = [];
  page.window.frameworkStabilizers = [];
  // A webpackChunk* array no runtime has adopted (native push).
  page.window.webpackChunkorphan = [];
  // A second runtime; "homepage" is preferred even though this one sorts first.
  const other = makeWebpack(page, "webpackChunkaaa", { 1: exportsOf({}) });
  const main = makeWebpack(page, "webpackChunkhomepage", standardModules(calls));

  run(page, "patchService.js");

  const { window } = page;
  const req = window.getModSys();

  check(req === main.require && !!req.m, "getModSys() returns the homepage runtime");
  check(window.getModSys() === window.patchRegistry.webpackRequire, "patchRegistry.webpackRequire is the same function");
  check(window.patchRegistry.runtime.chunkKey === "webpackChunkhomepage", "runtime.chunkKey records the chosen array");
  check(main.chunks.length === 1, "one probe chunk pushed, once");
  window.getModSys();
  check(main.chunks.length === 1, "second getModSys() does not probe again");
  check(other.chunks.length === 0, "other runtime not probed after a hit");
  check(window.dataLayer.length === 0 && window.frameworkStabilizers.length === 0, "non-webpack arrays untouched");
  check(window.webpackChunkorphan.length === 0, "unadopted webpackChunk* array untouched");

  // ------------------------------------------------------------ class index
  const stats = window.patchRegistry.runtime.stats;
  const found = window.findService("EpEventService");

  check(
    found && found.objectName === "EpEventService" && found.moduleId === "20" && found.exportKey === "Ev" &&
      found.prototype === found.classCtor.prototype && !!found.moduleExports,
    "findService() returns the standard descriptor"
  );
  check(stats.modulesScanned === 4 && stats.extensions === 1, "first lookup walks every module once");

  window.findService("EpEventService");
  window.findExportedClass({ serviceName: "OtherService", methodName: "save" });
  window.findExportedClass({ serviceName: "Nope", methodName: "broadcast" });
  check(stats.modulesScanned === 4 && stats.extensions === 1, "later lookups (hit and miss) walk nothing");
  check(main.evaluations[20] === 1, "modules are evaluated once");

  found.objectName = "tampered";
  check(window.findService("EpEventService").objectName === "EpEventService", "returned descriptor is a copy");

  check(window.findService("EpEventService", "noSuchMethod") === null, "methodName still narrows");
  check(
    window.findExportedClass({ methodName: "save", match: c => c.classCtor.name === "Plain" }).exportKey === "Plain",
    "match without serviceName"
  );
  check(
    window.findExportedClass({
      serviceName: "Nope",
      methodName: "save",
      alternateMatch: c => c.objectName === "OtherService"
    }).exportKey === "Other",
    "alternateMatch when serviceName does not match"
  );
  check(window.findExportedClass({ serviceName: "Nope", methodName: "save" }) === null, "no alternateMatch: null");

  // ------------------------------------------------------------- new chunks
  check(window.findService("LazyService") === null, "class in an unloaded chunk: not found");

  main.chunks.push([[7], {
    // Lower id than module 20, and also answers to EpEventService.broadcast.
    5: exportsOf({ Early: service("EpEventService", { broadcast() {} }) }),
    50: exportsOf({ Lazy: service("LazyService", { run() {} }) })
  }]);

  const before = stats.modulesScanned;

  check(window.findService("LazyService")?.moduleId === "50", "class from a new chunk is found");
  // Modules 5 and 50 are new; 40 threw earlier and is tried again.
  check(stats.modulesScanned === before + 3 && stats.extensions === 2, "only new (and failed) modules are walked");
  check(main.evaluations[20] === 1, "indexed modules are not evaluated again");
  check(
    window.findExportedClass({ serviceName: "EpEventService", methodName: "broadcast" }).moduleId === "5",
    "first match follows module-table order (lower id wins)"
  );

  window.patchRegistry.runtime.reset();
  window.findService("LazyService");
  check(stats.extensions === 3, "runtime.reset() forces a full walk");
}

// ------------------------------------------------ patching and patch metadata
{
  const page = makePage();
  const calls = [];
  const main = makeWebpack(page, "webpackChunkhomepage", standardModules(calls));

  run(page, "patchService.js");

  const { window } = page;
  const Ev = main.require(20).Ev;
  const original = Ev.prototype.broadcast;
  const instance = new Ev();

  check(
    window.patchService({
      patchName: "a",
      serviceName: "EpEventService",
      methodName: "broadcast",
      fixDescription: "test fix",
      once: () => calls.push("a.once"),
      before: () => calls.push("a.before"),
      after: (self, args, result) => calls.push(`a.after:${result}`)
    }) === true,
    "patchService() installs"
  );

  const entry = window.patchRegistry.get("a");

  check(entry.moduleId === "20" && entry.exportKey === "Ev", "entry records moduleId and exportKey");
  check(entry.kind === "method" && entry.serviceName === "EpEventService" && entry.enabled === true, "entry format unchanged");
  check(window.patchRegistry.fixes.a.description === "test fix", "fix registry unchanged");

  window.patchService({
    patchName: "b",
    serviceName: "EpEventService",
    methodName: "broadcast",
    order: -1,
    override: (next, self, args) => `[${next(...args)}]`
  });

  check(instance.broadcast("X") === "[sent:X]", "override wraps the original");
  check(
    calls.join(",") === "a.once,a.before,broadcast:X,a.after:[sent:X]",
    "once/before/after run in order around the call"
  );

  calls.length = 0;
  instance.broadcast("Y");
  check(!calls.includes("a.once"), "once runs once");

  window.patchRegistry.unpatch("a");
  check(instance.broadcast("Z") === "[sent:Z]", "unpatching one participant keeps the other");
  window.patchRegistry.unpatch("b");
  check(Ev.prototype.broadcast === original, "last unpatch restores the original");

  window.installMethodPatch(Ev.prototype, "broadcast", { patchName: "direct" });
  check(window.patchRegistry.get("direct").moduleId === null, "direct installMethodPatch: moduleId null");
  window.patchRegistry.unpatch("direct");

  check(window.patchService({ patchName: "x", serviceName: "Nope", methodName: "broadcast" }) === false, "unknown service returns false");

  // --------------------------------- a second core on a page already probed
  delete window.patchRegistry;
  vm.runInContext(
    fs.readFileSync(path.join(root, "patchService.js"), "utf8").replace(/const VERSION = "[^"]*"/, 'const VERSION = "second"'),
    window
  );
  check(window.patchRegistry.version === "second" && window.getModSys() === main.require, "a second core on the same page still finds the runtime");

  // ----------------------------------------------- no runtime on the page
  const bare = makePage();

  run(bare, "patchService.js");
  check(bare.window.getModSys() === null, "no webpack: getModSys() is null");
  check(bare.window.findService("EpEventService") === null, "no webpack: lookups return null");
}

// ------------------------------------------------- patch files still evaluate
{
  const page = makePage();
  const main = makeWebpack(page, "webpackChunkhomepage", standardModules([]));

  run(page, "patchService.js");
  run(page, "patchLoader.js");

  const names = fs.readdirSync(path.join(root, "patches")).filter(name => name.endsWith(".js") && !name.includes(" copy"));

  for (const name of names) {
    const file = page.window.patchLoader.apply(name, fs.readFileSync(path.join(root, "patches", name), "utf8"));

    check(file.status === "loaded", `patches/${name} evaluates (${file.error || "no error"})`);
  }

  check(main.require === page.window.getModSys(), "loader and patches share the one runtime");
  check(page.window.patchRegistry.version === "0.6.0", "core version 0.6.0");
}

console.log(`\n${checks} checks passed`);
