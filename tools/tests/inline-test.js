// inline-test.js
//   node tools/tests/inline-test.js
// The inline profile end to end in a fake Kinetic page: tools/build-inline.js
// builds the directive from this folder's core, loader and patches; the page
// runs its bootstrap, fetches the release with one GetApp call (answered as the
// directive answers it), keeps the files in a fake Cache Storage, and loads the
// manifest's default set. No server needed.
const fs = require("fs"), path = require("path"), vm = require("vm"), assert = require("assert"), crypto = require("crypto");
const { render } = require("../build-inject");
const { release } = require("../build-inline");

const ROOT = path.join(__dirname, "..", "..");
const UI = "9.9.9";
const APP = "Erp.UI.AbcCodeEntry", MENU = "IMMT1005";
let checks = 0;
const ok = (condition, what, detail) => { assert.ok(condition, what + (detail ? "\n" + detail : "")); checks++; };

const built = release(UI, ROOT);
const code = render({ scope: '{"app":["*"]}', releases: [built] });
const boot = code.match(/const string Boot = @"([^"]*)";/)[1].replace(/""/g, '"');
const defaults = Object.keys(built.files).length && built.defaults;

// What the directive tells a page in scope, and what it answers to the batch call.
const config = { v: { [UI]: { c: built.pins.core, l: built.pins.loader, m: built.pins.manifest } }, d: true, i: [], x: { a: APP, m: MENU } };

ok(code.includes(`{ "${UI}", new[] { "${built.pins.core}", "${built.pins.loader}", "${built.pins.manifest}" } },`), "the directive carries the pins of the release");
ok(Object.keys(built.files).every(name => code.includes(`files["${name}"] = @"`)), "the directive carries every file of the release");
ok(code.includes('const string InlineScope = @"{""app"":[""*""]}";'), "the directive carries the scope rule");

// Cache Storage shared by the pages given the same one, like the tabs of one browser.
function cacheStorage() {
  const entries = new Map(), pending = [];
  const cache = {
    match: key => Promise.resolve(entries.has(key) ? new Response(entries.get(key)) : undefined),
    put: (key, response) => { const done = response.text().then(text => { entries.set(key, text); }); pending.push(done); return done; },
    keys: () => Promise.resolve([...entries.keys()].map(key => ({ url: "https://tenant.example" + key }))),
    delete: request => Promise.resolve(entries.delete(request.url.replace("https://tenant.example", "")))
  };
  return { entries, settled: () => Promise.all(pending).then(() => new Promise(r => setTimeout(r, 10))), caches: { open: () => Promise.resolve(cache) } };
}

class EpEventService { getDefaultModel() { return { objectName: "EpEventService" }; } broadcast(t) { return t; } }
class ObjectManager { getServiceByName() { return null; } }
ObjectManager._current = new ObjectManager();
const modules = { 1: { a: EpEventService }, 3: { m: ObjectManager } };
const req = id => modules[id]; req.m = modules;

function page(files, extra = {}) {
  const logs = [], calls = [];
  const rest = { post: (service, method, body) => ({ subscribe: (resolve, reject) => {
    calls.push(service + "/" + method);
    assert.strictEqual(service + "/" + method, "Ice.LIB.MetaFXSvc/GetApp");
    // Kinetic sends GetApp as a GET: the request travels as JSON text.
    assert.strictEqual(typeof body.request, "string");
    const request = JSON.parse(body.request), context = request.properties.additionalContext;
    assert.strictEqual(request.id, APP); assert.strictEqual(context.menuId, MENU);
    const answer = Object.fromEntries(Object.entries(files).filter(([name]) => name.startsWith(context.patchServiceRelease + "/")));
    Promise.resolve({ returnObj: { Events: [{ id: "PatchService_Files", patchServiceFiles: answer }] } }).then(resolve, reject);
  } }) };
  const w = { console: { log: (...a) => logs.push("L " + a.join(" ")), warn: (...a) => logs.push("W " + a.join(" ")), error: (...a) => logs.push("E " + a.join(" ")) },
    setTimeout, clearTimeout, atob, btoa, TextDecoder, TextEncoder, Uint8Array, JSON, Promise, Object, Array, Error, crypto: crypto.webcrypto, UXPVersion: UI,
    document: { createElement: () => ({ setAttribute() {}, remove() {} }), head: { appendChild() {} } },
    webpackChunkhomepage: Object.assign([], { push: ([, , cb]) => cb(req) }),
    trans: { epSharedService: { epObjectManagerSvc: { getServiceByName: () => rest } } }, ...extra };
  w.window = w; w.globalThis = w; vm.createContext(w);
  const run = cfg => vm.runInContext(boot.replace("__CONFIG__", Buffer.from(JSON.stringify(cfg)).toString("base64")), w);
  return { w, logs, calls, run, ready: () => w.__patchServiceBoot.ready };
}

(async () => {
  const store = cacheStorage();
  const browser = { caches: store.caches, Response };

  // First page: one GetApp call brings the release; the default set loads.
  let p = page(built.files, browser);
  p.run(config);
  await p.ready();
  await store.settled();
  const b = p.w.__patchServiceBoot;
  ok(b.state === "loaded" && b.transport === "inline", "first page: loaded through the inline transport", p.logs.join("\n"));
  ok(p.calls.length === 1, "first page: one GetApp call for every file", p.calls.join());
  const status = p.w.patchLoader.status();
  ok(defaults.every(name => status.some(row => row.name === name && row.status === "loaded")), "the manifest's default set is loaded", JSON.stringify(status));
  ok(status.length === defaults.length, "nothing else is loaded", JSON.stringify(status.map(row => row.name)));
  ok(b.cache.hits === 0 && b.cache.misses === store.entries.size && store.entries.size >= 3, "every file read is kept in the cache by its hash", JSON.stringify(b.cache));

  // Next page in the same browser: no call at all.
  p = page(built.files, browser);
  p.run(config);
  await p.ready();
  ok(p.w.__patchServiceBoot.state === "loaded" && p.calls.length === 0, "next page: everything from the cache, no call", p.calls.join());
  ok(p.w.__patchServiceBoot.cache.misses === 0, "next page: no cache miss");

  // No Cache Storage (http, some private windows): still one call per page.
  p = page(built.files);
  p.run({ ...config, d: false, i: ["eventLogger.js"].filter(name => built.files[`${UI}/patches/${name}`]) });
  await p.ready();
  ok(p.w.__patchServiceBoot.state === "loaded" && p.calls.length === 1, "without Cache Storage: one call", p.logs.join("\n"));

  // A file that does not match its hash is not run.
  p = page({ ...built.files, [`${UI}/patchLoader.js`]: built.files[`${UI}/patchLoader.js`] + "\n//changed" });
  p.run(config);
  await p.ready();
  ok(p.w.__patchServiceBoot.state === "failed" && /patchLoader\.js: hash mismatch/.test(p.w.__patchServiceBoot.error), "a changed file is refused", p.w.__patchServiceBoot.error);

  // A page of a UI version the directive was not built for loads nothing.
  p = page(built.files, { UXPVersion: "1.0.0" });
  p.run(config);
  ok(p.w.__patchServiceBoot.state === "no-version" && p.calls.length === 0, "another UI version: nothing loaded, no call");

  console.log(`INLINE TEST PASSED (${checks} checks)`);
})().catch(error => { console.error("FAILED:", error.message); process.exit(1); });
