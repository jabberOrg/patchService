// Builds the inline profile: one method directive that carries the release
// files itself, so a tenant needs nothing else (no user codes, no files, no
// functions). Import the .bpm, and every app in the scope rule gets the
// manifest's default set.
//
//   node tools/build-inline.js --ui <uiVersion> [--ui <uiVersion> ...]
//        [--source <dir>] [--scope '<rule JSON>' | --scope ""] [--out <dir>]
//
//   --ui      a Kinetic UI version the files are released for (as
//             window.UXPVersion reports it). A page of another version loads
//             nothing. "--ui 15.0.138=<folder>" takes that version's files
//             from another folder (same layout as --source).
//   --source  folder with patchService.js, patchLoader.js and
//             patches/manifest.json plus the files it lists; default: this
//             repository
//   --scope   the rule that applies while no PSSCOPE user code is active,
//             default {"app":["*"]} (every app, every user). "" for none: then
//             only PSSCOPE user codes decide.
//   --out     default dist/inline
//
// Writes <out>/GetAppInject.cs (the directive code) and
// <out>/PatchServiceInject.bpm (Method Directives Maintenance > Actions >
// Import), and prints the hashes. Every manifest entry with a sha256 must match
// its file: node tools/update-manifest.js fills them in.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { render } = require("./build-inject");
const { bpm: makeBpm } = require("./lib/bpm");

const root = path.join(__dirname, "..");
const sha = text => crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

function options(argv) {
  const result = { ui: [], source: root, scope: '{"app":["*"]}', out: path.join(root, "dist", "inline") };

  for (let at = 0; at < argv.length; at++) {
    const key = argv[at];
    const next = () => {
      if (at + 1 >= argv.length) {
        throw new Error(`${key} needs a value`);
      }

      return argv[++at];
    };

    if (key === "--ui") result.ui.push(next());
    else if (key === "--source") result.source = path.resolve(next());
    else if (key === "--scope") result.scope = next();
    else if (key === "--out") result.out = path.resolve(next());
    else throw new Error(`unknown option ${key}`);
  }

  if (!result.ui.length) {
    throw new Error("name at least one UI version with --ui");
  }

  if (result.scope) {
    const rule = JSON.parse(result.scope);

    if (!Array.isArray(rule.app) || !rule.app.length) {
      throw new Error('--scope needs an "app" list, for example {"app":["*"]}');
    }

    result.scope = JSON.stringify(rule);
  }

  return result;
}

// One release: { uiVersion, pins, files } with files keyed by the path the
// page asks for ("<uiVersion>/patches/x.js").
function release(uiVersion, folder) {
  const read = name => {
    const file = path.join(folder, name);

    if (!fs.existsSync(file)) {
      throw new Error(`${file} is missing`);
    }

    return fs.readFileSync(file, "utf8");
  };

  const files = {};
  const core = read("patchService.js");
  const loader = read("patchLoader.js");
  const manifest = read("patches/manifest.json");
  const parsed = JSON.parse(manifest);
  const list = (Array.isArray(parsed) ? parsed : parsed.files).map(item => (typeof item === "string" ? { name: item } : item));

  files[`${uiVersion}/patchService.js`] = core;
  files[`${uiVersion}/patchLoader.js`] = loader;
  files[`${uiVersion}/patches/manifest.json`] = manifest;

  for (const entry of list) {
    const text = read(path.join("patches", entry.name));

    if (entry.sha256 && sha(text) !== String(entry.sha256).toLowerCase()) {
      throw new Error(`patches/${entry.name} does not match its sha256 in the manifest; run node tools/update-manifest.js`);
    }

    files[`${uiVersion}/patches/${entry.name}`] = text;
  }

  return {
    uiVersion,
    pins: { core: sha(core), loader: sha(loader), manifest: sha(manifest) },
    files,
    defaults: list.filter(entry => entry.enabled !== false).map(entry => entry.name)
  };
}

function build(argv) {
  const opts = options(argv);
  const releases = opts.ui.map(item => {
    const [uiVersion, folder] = item.split("=");

    if (!/^[0-9A-Za-z.\-]+$/.test(uiVersion)) {
      throw new Error(`not a UI version: ${uiVersion}`);
    }

    return release(uiVersion, folder ? path.resolve(root, folder) : opts.source);
  });

  const code = render({ scope: opts.scope, releases }).replace(/\r\n/g, "\n").replace(/\n+$/, "");
  const dataset = fs.readFileSync(path.join(root, "server", "bpm", "PatchServiceInject.dataset.xml"), "utf8");
  const bpm = makeBpm(dataset, code, "server/bpm/PatchServiceInject.dataset.xml");

  fs.mkdirSync(opts.out, { recursive: true });
  fs.writeFileSync(path.join(opts.out, "GetAppInject.cs"), code + "\n");
  fs.writeFileSync(path.join(opts.out, "PatchServiceInject.bpm"), bpm);

  return { opts, releases, code, bpm };
}

if (require.main === module) {
  try {
    const { opts, releases, code, bpm } = build(process.argv.slice(2));

    for (const r of releases) {
      console.log(`${r.uiVersion}: core ${r.pins.core.slice(0, 8)}…, loader ${r.pins.loader.slice(0, 8)}…, manifest ${r.pins.manifest.slice(0, 8)}…, ${Object.keys(r.files).length} files; default set: ${r.defaults.join(", ") || "none"}`);
    }

    console.log(`scope without PSSCOPE user codes: ${opts.scope || "none"}`);
    console.log(`${path.relative(root, path.join(opts.out, "GetAppInject.cs"))} (${code.length} chars), ${path.relative(root, path.join(opts.out, "PatchServiceInject.bpm"))} (${bpm.length} bytes)`);
  }
  catch (error) {
    console.error(`build-inline: ${error.message}`);
    process.exit(1);
  }
}

module.exports = { build, release };
