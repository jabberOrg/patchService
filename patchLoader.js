// patchLoader: fetches files by name, evaluates them, and tracks what each
// one installed so a file can be reloaded or unloaded cleanly.
//
// It does not know where files come from. Give it a transport:
//
//   patchLoader.configure({ fetchFile: name => Promise<response> });
//   patchLoader.load();
//
// `response` is what the Kinetic function returns: an object (or JSON string)
// carrying the content as `text`, or as a base64 blob (`base64`/`bin64`/`blob`).
// Key names are matched case-insensitively.
//
// Files are listed in a manifest (default "patches/manifest.json"):
//
//   { "files": [ "a.js", { "name": "b.js", "enabled": false, "order": 10 } ] }
//
// Files are stored per Kinetic UI version. configure({ uiVersion }) makes the
// loader read "<uiVersion>/patches/..." (pass root to override).
//
// Which entries load: every entry not marked "enabled": false (the default
// set), plus any entry named in configure({ include: [...] }), enabled or
// not. configure({ defaults: false }) drops the default set, leaving only
// the included names. The server decides both per app/layer/user group.
//
// An entry may carry "sha256" (hex, of the file's UTF-8 bytes). A file whose
// content does not match is not evaluated; whatever version is already
// running stays. tools/update-manifest.js fills these in. The manifest itself
// can be pinned with configure({ manifestSha256 }).
//
// An entry may carry "requires", a list of what the file needs to work:
//
//   "requires": [
//     { "type": "patch", "id": "patchHelperPatch.js" },
//     { "type": "function", "id": "MyLib.MyFunction", "source": "server/deps/MyLib.MyFunction.cs" }
//   ]
//
// A "patch" requirement names another manifest entry: it is loaded first,
// and loaded even if nothing else selected it. If it cannot be loaded, the
// file that needs it is not loaded either. Every other type (function,
// directive, udcode, ...) is something on the server that the loader cannot
// check: it is shown in status() and printed when the file fails to load.
// tools/release.js checks the list and writes the install checklist.
//
// .js files run with patchService, patchComponent, registerComponent,
// registerEventAction, getService and patchRegistry in scope. A file may
// return a function (or { dispose }) that is called when it is unloaded.
// .css files are injected as a <style> element.
//
// Optional: configure({ putFile: (name, base64) => Promise<response> }) to
// enable patchLoader.upload(name, text), which writes a file to the server.
//
// Optional: configure({ cache }), a browser cache keyed by SHA-256 (the
// bootstrap passes one). The manifest and every entry with a "sha256" are read
// through cache.text(path, sha256, fetchText), which checks the hash of a
// cached or fetched copy; entries without a hash are always fetched. After a
// load, cache.prune(hashes) drops copies the manifest no longer names.
//
// Requires patchService.js to be loaded first.
(function () {
  "use strict";

  const VERSION = "0.5.0";

  if (window.patchLoader?.version === VERSION) {
    return;
  }

  const TEXT_KEYS = ["text", "content", "source"];
  const BASE64_KEYS = ["base64", "bin64", "blob", "data"];

  const state = {
    fetchFile: null,
    putFile: null,
    cache: null,
    root: "patches/",
    uiVersion: null,
    defaults: true,
    include: [],
    manifestName: "manifest.json",
    manifestSha256: null,
    files: {},
    // name -> message, for files the last load() refused or could not fetch.
    problems: {},
    // name -> server pieces the file needs (from the manifest's "requires").
    requires: {},
    loading: null
  };

  async function sha256Hex(text) {
    if (!globalThis.crypto?.subtle) {
      throw new Error("hash check needs crypto.subtle (https only)");
    }

    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));

    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  }

  // Throws unless `text` hashes to `expected`. No-op when nothing is expected.
  async function verifyHash(name, text, expected) {
    if (!expected) {
      return;
    }

    const actual = await sha256Hex(text);

    if (actual !== String(expected).toLowerCase()) {
      throw new Error(`${name}: hash mismatch (expected ${expected}, got ${actual})`);
    }
  }

  function decodeBase64(value) {
    const binary = atob(value);
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));

    return new TextDecoder("utf-8").decode(bytes);
  }

  function pick(obj, keys) {
    for (const key of Object.keys(obj)) {
      if (keys.includes(key.toLowerCase()) && typeof obj[key] === "string" && obj[key]) {
        return obj[key];
      }
    }

    return null;
  }

  // Pulls the file text out of whatever the transport returned.
  function readResponse(response, name) {
    let value = response;

    // Unwrap up to two layers: a JSON string, or an object whose only
    // string field is itself the JSON payload (a single output parameter).
    for (let depth = 0; depth < 3; depth++) {
      if (typeof value === "string") {
        try {
          value = JSON.parse(value);
        }
        catch {
          throw new Error(`${name}: response is not JSON`);
        }
      }

      if (!value || typeof value !== "object") {
        break;
      }

      const text = pick(value, TEXT_KEYS);

      if (text !== null) {
        return text;
      }

      const base64 = pick(value, BASE64_KEYS);

      if (base64 !== null) {
        return decodeBase64(base64);
      }

      const error = pick(value, ["error"]);

      if (error !== null) {
        throw new Error(`${name}: ${error}`);
      }

      const strings = Object.values(value).filter(item => typeof item === "string" && item);

      if (strings.length !== 1) {
        break;
      }

      value = strings[0];
    }

    throw new Error(`${name}: response has no text or base64 content`);
  }

  async function fetchPath(path) {
    if (typeof state.fetchFile !== "function") {
      throw new Error("patchLoader: no fetchFile configured");
    }

    return readResponse(await state.fetchFile(path), path);
  }

  function fetchText(name) {
    return fetchPath(state.root + name);
  }

  // The text of a file, checked against `expected` if one is given. With a
  // cache and a hash, a copy kept in the browser is used when it still matches.
  async function fetchVerified(name, expected) {
    if (expected && typeof state.cache?.text === "function") {
      return state.cache.text(state.root + name, String(expected).toLowerCase(), fetchPath);
    }

    const text = await fetchText(name);

    await verifyHash(name, text, expected);

    return text;
  }

  // Drops cached copies that neither the manifest nor the bootstrap's pins
  // name. Never fails a load.
  function pruneCache(manifestText) {
    if (typeof state.cache?.prune !== "function") {
      return;
    }

    try {
      const parsed = JSON.parse(manifestText);
      const list = Array.isArray(parsed) ? parsed : parsed.files;
      const hashes = list.map(item => item?.sha256).filter(Boolean);

      Promise.resolve(state.cache.prune([state.manifestSha256, ...hashes])).catch(() => null);
    }
    catch {
      // Parsed once already; nothing to do if it fails here.
    }
  }

  function encodeBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = "";

    for (const byte of bytes) {
      binary += String.fromCharCode(byte);
    }

    return btoa(binary);
  }

  // Writes a text file to the server through the putFile transport
  // ((name, base64) => Promise<response>). Resolves with the response;
  // rejects if the response reports ok: false or an error.
  async function upload(name, text) {
    if (typeof state.putFile !== "function") {
      throw new Error("patchLoader: no putFile configured");
    }

    const path = state.root + name;
    let response = await state.putFile(path, encodeBase64(text));

    if (typeof response === "string") {
      try {
        response = JSON.parse(response);
      }
      catch {
      }
    }

    const error = response && typeof response === "object"
      ? pick(response, ["error"])
      : null;

    if (error !== null || response?.ok === false || response?.Ok === false) {
      throw new Error(`${path}: ${error || "upload failed"}`);
    }

    return response;
  }

  function parseManifest(text) {
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : parsed.files;

    if (!Array.isArray(list)) {
      throw new Error("manifest must be an array or have a files array");
    }

    const entries = list
      .map(item => (typeof item === "string" ? { name: item } : item))
      .filter(item => item?.name)
      .map(item => {
        const requires = (Array.isArray(item.requires) ? item.requires : [])
          .filter(need => need?.type && need?.id)
          .map(need => ({ type: String(need.type).toLowerCase(), id: String(need.id) }));

        return {
          name: item.name,
          order: Number(item.order) || 0,
          sha256: item.sha256 || null,
          enabled: item.enabled !== false,
          // Other manifest entries this file needs loaded first.
          needs: requires.filter(need => need.type === "patch").map(need => need.id),
          // Server pieces it needs, as text: the loader cannot check these.
          requires: requires.filter(need => need.type !== "patch").map(need => `${need.type} ${need.id}`)
        };
      })
      .sort((a, b) => a.order - b.order);

    const byName = new Map(entries.map(entry => [entry.name, entry]));
    const wanted = [];
    const seen = new Set();

    // Required patches go in front of the file that needs them, selected or not.
    const add = entry => {
      if (seen.has(entry.name)) {
        return;
      }

      seen.add(entry.name);

      for (const name of entry.needs) {
        if (byName.has(name)) {
          add(byName.get(name));
        }
      }

      wanted.push(entry);
    };

    entries
      .filter(entry => state.include.includes(entry.name) || (state.defaults && entry.enabled))
      .forEach(add);

    return wanted;
  }

  function removeInstalledBy(name) {
    for (const patchName of window.patchRegistry.list()) {
      if (window.patchRegistry.get(patchName)?.source === name) {
        window.patchRegistry.unpatch(patchName);
      }
    }
  }

  function unload(name) {
    const file = state.files[name];

    if (!file) {
      return false;
    }

    try {
      file.dispose?.();
    }
    catch (e) {
      console.error(`[patchLoader] ${name} dispose failed`, e);
    }

    file.element?.remove();
    removeInstalledBy(name);

    delete state.files[name];

    return true;
  }

  // Evaluates one file. Unchanged text is skipped; changed text replaces
  // everything the previous version of the file installed.
  function apply(name, text) {
    const previous = state.files[name];

    if (previous?.status === "loaded" && previous.text === text) {
      return previous;
    }

    unload(name);

    const file = {
      name,
      text,
      status: "loaded",
      error: null,
      dispose: null,
      element: null,
      loadedAt: new Date().toISOString()
    };

    state.files[name] = file;

    try {
      if (name.toLowerCase().endsWith(".css")) {
        file.element = document.createElement("style");
        file.element.setAttribute("data-patch-source", name);
        file.element.textContent = text;
        document.head.appendChild(file.element);
      }
      else {
        const run = new Function(
          "patchService",
          "patchComponent",
          "registerComponent",
          "registerEventAction",
          "getService",
          "patchRegistry",
          `${text}\n//# sourceURL=patchService/${encodeURI(name)}`
        );

        window.patchRegistry.currentSource = name;

        const result = run(
          window.patchService,
          window.patchComponent,
          window.registerComponent,
          window.registerEventAction,
          window.getService,
          window.patchRegistry
        );

        if (typeof result === "function") {
          file.dispose = result;
        }
        else if (typeof result?.dispose === "function") {
          file.dispose = () => result.dispose();
        }
      }
    }
    catch (e) {
      file.status = "failed";
      file.error = e;

      // Don't leave a half-installed file behind.
      removeInstalledBy(name);

      console.error(`[patchLoader] ${name} failed`, e);
    }
    finally {
      window.patchRegistry.currentSource = null;
    }

    return file;
  }

  async function loadAll() {
    // A manifest that fails its pin stops the whole load: nothing changes.
    const manifestText = await fetchVerified(state.manifestName, state.manifestSha256);

    const wanted = parseManifest(manifestText);
    const wantedNames = new Set(wanted.map(item => item.name));

    state.problems = {};

    // Removed from the manifest, or disabled in it.
    for (const name of Object.keys(state.files)) {
      if (!wantedNames.has(name)) {
        unload(name);
      }
    }

    const fetched = await Promise.all(
      wanted.map(item =>
        fetchVerified(item.name, item.sha256)
          .then(text => ({ text }))
          .catch(error => ({ error }))
      )
    );

    state.requires = {};

    const explain = item => {
      if (item.requires.length) {
        console.warn(`[patchLoader] ${item.name} requires: ${item.requires.join(", ")}`);
      }
    };

    wanted.forEach((item, index) => {
      const { text } = fetched[index];
      // A required patch that is missing from the manifest or is not running.
      const missing = item.needs.find(name => state.files[name]?.status !== "loaded");
      const error = fetched[index].error || (missing ? new Error(`required patch ${missing} is not loaded`) : null);

      state.requires[item.name] = item.requires;

      if (error) {
        // Not fetched, failed its hash, or missing a patch it needs: keep
        // whatever version is running.
        state.problems[item.name] = String(error.message || error);
        console.error(`[patchLoader] ${item.name} not loaded`, error);
        explain(item);
        return;
      }

      if (apply(item.name, text).status === "failed") {
        explain(item);
      }
    });

    pruneCache(manifestText);

    const rows = status();
    const summary = rows.map(row => `${row.name}=${row.status}`).join(", ") || "nothing to load";

    console.log(`[patchLoader] ${state.root} ${summary}`);

    return rows;
  }

  // Loads (or reloads) everything in the manifest. Safe to call repeatedly.
  function load() {
    state.loading ??= loadAll().finally(() => {
      state.loading = null;
    });

    return state.loading;
  }

  function status() {
    const rows = Object.values(state.files).map(file => ({
      name: file.name,
      status: file.status,
      error: file.error ? String(file.error.message || file.error) : "",
      installed: window.patchRegistry.list().filter(
        patchName => window.patchRegistry.get(patchName)?.source === file.name
      ),
      requires: state.requires[file.name] || [],
      loadedAt: file.loadedAt
    }));

    for (const [name, message] of Object.entries(state.problems)) {
      const row = rows.find(item => item.name === name);

      if (row) {
        // An older version is still running; the new one was refused.
        row.status = "stale";
        row.error = message;
      }
      else {
        rows.push({ name, status: "rejected", error: message, installed: [], requires: state.requires[name] || [], loadedAt: "" });
      }
    }

    return rows;
  }

  window.patchLoader = {
    version: VERSION,

    configure({ fetchFile, putFile, cache, root, uiVersion, defaults, include, manifestName, manifestSha256 } = {}) {
      if (uiVersion !== undefined) {
        state.uiVersion = uiVersion;
        state.root = uiVersion ? `${uiVersion}/patches/` : "patches/";
      }

      if (defaults !== undefined) state.defaults = defaults !== false;
      if (include !== undefined) state.include = Array.isArray(include) ? include : [];
      if (manifestSha256 !== undefined) state.manifestSha256 = manifestSha256;
      if (fetchFile !== undefined) state.fetchFile = fetchFile;
      if (putFile !== undefined) state.putFile = putFile;
      if (cache !== undefined) state.cache = cache;
      if (root !== undefined) state.root = root;
      if (manifestName !== undefined) state.manifestName = manifestName;

      return this;
    },

    get uiVersion() {
      return state.uiVersion;
    },

    get root() {
      return state.root;
    },

    load,
    reload: load,
    upload,
    apply,
    unload,
    status
  };
})();
