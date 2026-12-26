import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { xlsxConverter } from "../../src/converters/xlsx.ts";
import { defaultLimits } from "../../src/limits.ts";
import { toCanonical } from "../../src/serialize.ts";

test("workbook parts prefer exact names and tolerate escaped and invalid targets", async () => {
  const budget = readFileSync(new URL("../fixtures/xlsx/budget.xlsx", import.meta.url));
  const mediaType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  for (const [target, stored] of [
    ["my%20s", "my s"],
    ["my%20s", "my%20s"],
    ["100%", "100%"],
  ] as const) {
    const files = unzipSync(budget);
    const rels = "xl/_rels/workbook.xml.rels";
    let xml = strFromU8(files[rels]!);
    for (const [original, prefix] of [
      ["worksheets/sheet1.xml", "worksheets/"],
      ["sharedStrings.xml", "strings-"],
      ["styles.xml", "styles-"],
    ] as const) {
      const name = prefix + target + ".xml";
      xml = xml.replace(original, name);
      files["xl/" + prefix + stored + ".xml"] = files["xl/" + original]!;
      delete files["xl/" + original];
      if (stored === "my%20s") files["xl/" + prefix + "my s.xml"] = strToU8("<empty/>");
    }
    files[rels] = strToU8(xml);
    const result = await xlsxConverter.convert({
      bytes: zipSync(files),
      mediaType,
      hints: {},
      limits: defaultLimits,
      depth: 0,
    });
    const doc = toCanonical(result, mediaType, {
      name: "@clockgrove/groveconvert",
      version: "0.0.0",
      converter: "xlsx",
      leavesMachine: false,
    });
    assert.deepEqual(doc.warnings, [], stored);
    assert.ok(doc.markdown.includes("| Rent | 1200.5 | 2024-01-01 | TRUE |"), stored);
  }
});
