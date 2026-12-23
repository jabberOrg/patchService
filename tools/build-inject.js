// Builds server/GetAppInject.cs (the body of the GetApp method directive)
// from server/GetAppInject.template.cs and the expression in bootstrap.js.
//
//   node tools/build-inject.js           write server/GetAppInject.cs
//   node tools/build-inject.js --check   exit 1 if it is out of date
//
// The expression is joined into one line and checked against the rules in
// bootstrap.js, because Kinetic pre-processes the string before running it.
//
// The standard build leaves the inline profile's tables empty; render() with
// releases fills them (tools/build-inline.js).
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = name => fs.readFileSync(path.join(root, name), "utf8").replace(/\r\n/g, "\n");

function expression() {
  const source = read("bootstrap.js");
  const start = source.indexOf("\n//#_\n");
  const end = source.indexOf("\n//_#");

  if (start < 0 || end < start) {
    throw new Error("bootstrap.js: marker lines not found");
  }

  const body = source.slice(start + 6, end);
  const oneLine = body.split("\n").map(line => line.trim()).filter(Boolean).join(" ");

  const banned = [
    ['"', "double quote"],
    ["%", "percent sign"],
    ["#_", "expression start marker"],
    ["_#", "expression end marker"],
    ["~_", "control expression marker"],
    ["`", "template literal"],
    ["=>", "arrow function"]
  ];

  for (const [text, label] of banned) {
    if (oneLine.includes(text)) {
      throw new Error(`bootstrap.js: expression contains a ${label} (${text})`);
    }
  }

  if (body.split("\n").some(line => line.trim().startsWith("//"))) {
    throw new Error("bootstrap.js: line comment inside the expression");
  }

  if (!oneLine.includes("'__CONFIG__'")) {
    throw new Error("bootstrap.js: '__CONFIG__' placeholder missing");
  }

  // Must still parse once joined.
  new Function("return " + oneLine);

  return oneLine;
}

// A C# verbatim string literal's content.
const verbatim = text => text.replace(/"/g, '""');

// The directive code. inline: { scope: "<rule JSON>" or "", releases: [{
// uiVersion, pins: { core, loader, manifest }, files: { path: text } }] }.
function render(inline = { scope: "", releases: [] }) {
  const pins = inline.releases
    .map(r => `    { "${r.uiVersion}", new[] { "${r.pins.core}", "${r.pins.loader}", "${r.pins.manifest}" } },`)
    .join("\n");
  const files = inline.releases
    .map(r => [
      `    if (string.Equals(version, "${r.uiVersion}", StringComparison.OrdinalIgnoreCase))`,
      "    {",
      ...Object.entries(r.files).map(([name, text]) => `        files["${name}"] = @"${verbatim(text)}";`),
      "    }",
      ""
    ].join("\n"))
    .join("\n");

  return read("server/GetAppInject.template.cs")
    .replace("__BOOT__", () => expression())
    .replace("__INLINE_SCOPE__", () => verbatim(inline.scope || ""))
    .replace("__INLINE_PINS__\n", () => (pins ? pins + "\n" : ""))
    .replace("__INLINE_FILES__\n", () => files);
}

module.exports = { expression, render };

if (require.main !== module) {
  return;
}

const output = render();
const target = path.join(root, "server", "GetAppInject.cs");

if (process.argv.includes("--check")) {
  const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8").replace(/\r\n/g, "\n") : "";

  process.exit(current === output ? 0 : 1);
}

fs.writeFileSync(target, output);
console.log(`server/GetAppInject.cs written (${output.length} chars, expression ${expression().length})`);

