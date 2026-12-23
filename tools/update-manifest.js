// Fills in "sha256" for every file listed in patches/manifest.json, from the
// files on disk, and prints the manifest's own hash (for manifestSha256).
//
//   node tools/update-manifest.js           rewrite patches/manifest.json
//   node tools/update-manifest.js --check   exit 1 if any hash is out of date
//
// Run it after editing a patch and before deploying. Deploy the files exactly
// as they are on disk: the hash is of the raw bytes, so a changed line ending
// or an added BOM is a mismatch. Entries keep their "enabled" and "order".
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const patchesDir = path.join(__dirname, "..", "patches");
const manifestPath = path.join(patchesDir, "manifest.json");
const check = process.argv.includes("--check");

const sha256 = buffer => crypto.createHash("sha256").update(buffer).digest("hex");

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const list = Array.isArray(manifest) ? manifest : manifest.files;
let stale = 0;

const files = list.map(item => {
  const entry = typeof item === "string" ? { name: item } : { ...item };
  const filePath = path.join(patchesDir, entry.name);

  if (!fs.existsSync(filePath)) {
    console.error(`missing: ${entry.name}`);
    stale++;
    return entry;
  }

  const hash = sha256(fs.readFileSync(filePath));

  if (entry.sha256 !== hash) {
    stale++;
    console.log(`${check ? "out of date" : "updated"}: ${entry.name}`);
  }

  entry.sha256 = hash;
  return entry;
});

if (check) {
  process.exit(stale ? 1 : 0);
}

const text = JSON.stringify({ files }, null, 2) + "\n";

fs.writeFileSync(manifestPath, text);
console.log(`manifest.json sha256: ${sha256(Buffer.from(text))}`);
