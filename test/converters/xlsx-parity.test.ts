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

const budget = () =>
  unzipSync(readFileSync(new URL("../fixtures/xlsx/budget.xlsx", import.meta.url)));
const first = "xl/worksheets/sheet1.xml";
const convert = (bytes: Uint8Array) =>
  xlsxConverter.convert({
    bytes,
    mediaType: xlsxConverter.accepts[0] as string,
    hints: {},
    limits: defaultLimits,
    depth: 0,
  });

async function both(parts: Record<string, Uint8Array>) {
  const formatted = await convert(zipSync(parts));
  parts[first] = strToU8(strFromU8(parts[first] as Uint8Array) + "<!-- end -->");
  const stored = await convert(zipSync(parts));
  assert.deepEqual(formatted.warnings, []);
  assert.deepEqual(
    stored.warnings.map((w) => w.code),
    ["cell_formats_ignored"],
  );
  assert.deepEqual(formatted.anchors, stored.anchors);
  return [formatted, stored];
}

const worksheet = (rows: string, extra = "") =>
  strToU8(
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData>${extra}</worksheet>`,
  );
const row = '<row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c></row>';

test("XLSX keeps a CDATA column beside ordinary values", async () => {
  const parts = budget();
  parts[first] = worksheet(
    [1, 2]
      .map(
        (n) =>
          `<row r="${n}"><c r="A${n}"><v>${n}</v></c><c r="B${n}" t="inlineStr"><is><t><![CDATA[Rent]]></t></is></c></row>`,
      )
      .join(""),
  );
  for (const doc of await both(parts)) {
    assert.equal(doc.anchors[0]?.range, "A1:B2");
    assert.equal(JSON.stringify(doc.tree).match(/Rent/g)?.length, 2);
  }
});

test("XLSX excludes merge-only rows and columns", async () => {
  const parts = budget();
  parts[first] = worksheet(
    row + '<row r="2"><c r="A2"><v>3</v></c><c r="B2"><v>4</v></c></row>',
    '<mergeCells count="2"><mergeCell ref="A2:A4"/><mergeCell ref="B2:D2"/></mergeCells>',
  );
  for (const doc of await both(parts)) assert.equal(doc.anchors[0]?.range, "A1:B2");
});

test("XLSX trims trailing rows hidden by number formats in both readers", async () => {
  const parts = budget();
  for (const [format, value] of [
    ["0;-0;;@", 0],
    [";;;", 7],
  ] as const) {
    parts["xl/styles.xml"] = strToU8(
      strFromU8(budget()["xl/styles.xml"] as Uint8Array)
        .replace(
          "<fonts",
          `<numFmts count="1"><numFmt numFmtId="164" formatCode="${format}"/></numFmts><fonts`,
        )
        .replace('numFmtId="14"', 'numFmtId="164"'),
    );
    parts[first] = worksheet(row + `<row r="2"><c r="A2" s="1"><v>${value}</v></c></row>`);
    for (const doc of await both(parts)) assert.equal(doc.anchors[0]?.range, "A1:B1");
  }
});

test("XLSX chart sheets keep their heading and the next worksheet keeps its data", async () => {
  const parts = budget();
  const rels = "xl/_rels/workbook.xml.rels";
  parts[rels] = strToU8(
    strFromU8(parts[rels] as Uint8Array)
      .replace('/worksheet"', '/chartsheet"')
      .replace("worksheets/sheet1", "chartsheets/sheet1"),
  );
  delete parts[first];
  parts["xl/chartsheets/sheet1.xml"] = strToU8(
    '<chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
  );
  const formatted = await convert(zipSync(parts));
  const second = "xl/worksheets/sheet2.xml";
  parts[second] = strToU8(strFromU8(parts[second] as Uint8Array) + "<!-- end -->");
  const stored = await convert(zipSync(parts));
  assert.deepEqual(formatted.warnings, []);
  assert.deepEqual(
    stored.warnings.map((w) => w.code),
    ["cell_formats_ignored"],
  );
  assert.deepEqual(stored.tree, formatted.tree);
  assert.equal(stored.tree.children[0]?.type, "heading");
  assert.deepEqual(stored.anchors, [{ id: "a1", sheet: "Notes", range: "A1:A2" }]);
});

test("XLSX recovers sheet names after a corrupt deflate block", async () => {
  const parts = budget();
  const bytes = zipSync({ [first]: parts[first] as Uint8Array, ...parts });
  // First local ZIP header has a 30-byte fixed part and no extra field.
  bytes[30 + first.length] = 7;
  const doc = await convert(bytes);
  assert.deepEqual(doc.metadata?.properties?.sheets, ["Budget", "Notes"]);
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["cell_formats_ignored", "sheet_failed", "sheet_failed"],
  );
});
