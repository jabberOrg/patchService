// Helpers for importable directive files (.bpm).
//
// A .bpm file is what Method Directives Maintenance and Data Directives
// Maintenance export and import (Actions > Import): a zip holding "version"
// and "BpMethodDataset", an XML dataset in which the directive's code is one
// attribute of its Custom Code step. The datasets in server/bpm/*.dataset.xml
// hold the marker @@CODE@@ where the code goes. Import decides the company and
// gives the directive the dataset's id if that id is free in the tenant,
// otherwise a new one: an import never replaces a directive.
const { zip } = require("./zip");

const MARK = "@@CODE@@";
const VERSION = "5.2.100.0";

// The code is an XML attribute inside the directive's XAML, and the XAML is
// the text of the dataset's <Body> element: escaped once for each.
const attribute = text => text
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  .replace(/\t/g, "&#x9;").replace(/\r/g, "&#xD;").replace(/\n/g, "&#xA;");
const element = text => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// The zip entries of a .bpm for this dataset text and directive code.
function bpmItems(dataset, code, label = "dataset") {
  if (dataset.split(MARK).length !== 2) {
    throw new Error(`${label} must hold the marker ${MARK} exactly once`);
  }

  return [
    { name: "version", data: Buffer.from(VERSION, "utf8") },
    { name: "BpMethodDataset", data: Buffer.from(dataset.replace(MARK, () => element(attribute(code))), "utf8") }
  ];
}

const bpm = (dataset, code, label) => zip(bpmItems(dataset, code, label));

module.exports = { MARK, VERSION, attribute, element, bpmItems, bpm };
