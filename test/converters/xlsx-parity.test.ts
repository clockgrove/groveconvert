import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { xlsxConverter } from "../../src/converters/xlsx.ts";
import { defaultLimits } from "../../src/limits.ts";

test("formatted and stored values share sheet names, visibility, warnings and ranges", async () => {
  const parts = unzipSync(readFileSync(new URL("../fixtures/xlsx/budget.xlsx", import.meta.url)));
  const book = "xl/workbook.xml";
  parts[book] = strToU8(
    strFromU8(parts[book] as Uint8Array).replace(
      'name="Budget"',
      'state="veryHidden" name="A &amp; B_x0021_"',
    ),
  );
  const sheet = (rows: string) =>
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
  parts["xl/worksheets/sheet1.xml"] = strToU8(
    sheet(
      '<row r="2"><c r="B2"><f>1+1</f></c></row>' +
        '<row r="3" hidden="1"><c r="C3"><v>7</v></c></row>' +
        '<row r="4"><c r="D4"><f>2+2</f><v/></c></row>' +
        '<row r="8"><c r="C8" t="inlineStr"><is><t xml:space="preserve"> </t></is></c></row>',
    ),
  );
  const read = (suffix: string) => {
    parts["xl/worksheets/sheet2.xml"] = strToU8(
      sheet('<row r="5"><c r="E5"><f>3+3</f></c></row>') + suffix,
    );
    return xlsxConverter.convert({
      bytes: zipSync(parts),
      mediaType: xlsxConverter.accepts[0] as string,
      hints: {},
      limits: defaultLimits,
      depth: 0,
    });
  };
  const formatted = await read("");
  // A trailing XML comment defeats the formatted reader's end-tag check without changing any cells.
  const raw = await read("<!-- end -->");
  assert.equal(raw.warnings[0]?.code, "cell_formats_ignored");
  assert.deepEqual(raw.metadata?.properties, {
    sheets: ["A & B!", "Notes"],
    hiddenSheets: ["A & B!"],
  });
  assert.deepEqual(raw.anchors, [
    { id: "a1", sheet: "A & B!", range: "B2:D4" },
    { id: "a2", sheet: "Notes", range: "E5:E5" },
  ]);
  assert.deepEqual(
    raw.warnings.slice(1).map((w) => [w.code, w.anchor, w.message.match(/^\d+/)?.[0]]),
    [
      ["hidden_text_kept", "a1", undefined],
      ["formula_not_cached", "a1", "2"],
      ["formula_not_cached", "a2", "1"],
    ],
  );
  assert.deepEqual(formatted.metadata, raw.metadata);
  assert.deepEqual(formatted.anchors, raw.anchors);
  assert.deepEqual(formatted.warnings, raw.warnings.slice(1));
  assert.deepEqual(formatted.tree, raw.tree);
});
