import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { xlsxConverter } from "../../src/converters/xlsx.ts";
import { defaultLimits } from "../../src/limits.ts";
import { canonicalDocumentSchema } from "../../src/schema.ts";
import { toCanonical } from "../../src/serialize.ts";
import { validate } from "../support/json-schema.ts";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const XLSM = "application/vnd.ms-excel.sheet.macroEnabled.12";
const producer = {
  name: "@clockgrove/groveconvert",
  version: "0.0.0",
  converter: "xlsx",
  leavesMachine: false,
};
const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../fixtures/xlsx/${name}`, import.meta.url)));
const input = (bytes: Uint8Array, mediaType: string) => ({
  bytes,
  mediaType,
  hints: {},
  limits: defaultLimits,
  depth: 0,
});

const markdown = [
  "## Budget",
  "",
  "| Item | Amount | Due | Paid |",
  "| - | - | - | - |",
  "| Rent | 1200.5 | 2024-01-01 | TRUE |",
  "| Food | 300 | 2024-02-01 | FALSE |",
  "",
  "## Notes",
  "",
  "| Note |",
  "| - |",
  "| Reviewed |",
  "",
].join("\n");

test("xlsx fixture: markdown, metadata, anchors, segments, schema", async () => {
  const result = await xlsxConverter.convert(input(fixture("budget.xlsx"), XLSX));
  const doc = toCanonical(result, XLSX, producer);
  assert.equal(doc.markdown, markdown);
  assert.deepEqual(doc.anchors, [
    { id: "a1", sheet: "Budget", range: "B2:E4" },
    { id: "a2", sheet: "Notes", range: "A1:A2" },
  ]);
  assert.deepEqual(
    doc.segments.map((s) => [doc.markdown.slice(s.start, s.end), s.anchors]),
    [
      [markdown.slice(0, markdown.indexOf("\n\n## Notes")), ["a1"]],
      [markdown.slice(markdown.indexOf("## Notes")).trimEnd(), ["a2"]],
    ],
  );
  assert.deepEqual(doc.metadata, {
    mediaType: XLSX,
    title: "Budget & plan",
    properties: { sheets: ["Budget", "Notes"] },
  });
  assert.deepEqual(doc.warnings, []);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("xlsm fixture: same content, macros ignored", async () => {
  const result = await xlsxConverter.convert(input(fixture("budget.xlsm"), XLSM));
  const doc = toCanonical(result, XLSM, producer);
  assert.equal(doc.markdown, markdown);
  assert.deepEqual(doc.warnings, [
    { code: "macros_ignored", message: "the workbook contains macros; they were not run" },
  ]);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("a sheet that fails to parse is a warning and the rest converts", async () => {
  const parts = unzipSync(fixture("budget.xlsx"));
  parts["xl/worksheets/sheet1.xml"] = strToU8("<worksheet><sheetData><row");
  const result = await xlsxConverter.convert(input(zipSync(parts), XLSX));
  const doc = toCanonical(result, XLSX, producer);
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["cell_formats_ignored", "sheet_failed"],
  );
  assert.ok(doc.markdown.startsWith("## Notes"));
  assert.deepEqual(doc.anchors, [{ id: "a1", sheet: "Notes", range: "A1:A2" }]);
});

test("estimate counts sheets", async () => {
  assert.deepEqual(await xlsxConverter.estimate(input(fixture("budget.xlsx"), XLSX)), {
    mediaType: XLSX,
    bytes: fixture("budget.xlsx").byteLength,
    pages: 2,
    pagesExact: true,
  });
});

test("garbage input is convert_failed", async () => {
  await assert.rejects(xlsxConverter.convert(input(new Uint8Array([1, 2, 3]), XLSX)), {
    code: "convert_failed",
  });
});

test("sheet names: quoted, prefixed and numeric references", async () => {
  const parts = unzipSync(fixture("budget.xlsx"));
  const workbook = new TextDecoder().decode(parts["xl/workbook.xml"]);
  parts["xl/workbook.xml"] = strToU8(
    workbook
      .replace(/<(\/?)(workbook|sheets|sheet)\b/g, "<$1x:$2")
      .replace('xmlns="', 'xmlns:x="')
      .replace('name="Budget"', "name='Bu&#38;dget'"),
  );
  const result = await xlsxConverter.convert(input(zipSync(parts), XLSX));
  const doc = toCanonical(result, XLSX, producer);
  assert.deepEqual(doc.metadata.properties?.sheets, ["Bu&dget", "Notes"]);
  assert.ok(doc.markdown.startsWith("## Bu\\&dget\n") || doc.markdown.startsWith("## Bu&dget\n"));
  assert.equal(doc.anchors[0]?.sheet, "Bu&dget");
});

test("a workbook with no sheets is convert_failed, not an empty document", async () => {
  const parts = unzipSync(fixture("budget.xlsx"));
  parts["xl/workbook.xml"] = strToU8(
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets/></workbook>',
  );
  await assert.rejects(xlsxConverter.convert(input(zipSync(parts), XLSX)), {
    code: "convert_failed",
  });
});

/** budget.xlsx with parts replaced, or left out when undefined. */
function budgetWith(changes: Record<string, string | undefined>): Uint8Array {
  const parts = unzipSync(fixture("budget.xlsx"));
  for (const [name, xml] of Object.entries(changes)) {
    if (xml === undefined) delete parts[name];
    else parts[name] = strToU8(xml);
  }
  return zipSync(parts);
}

const damaged = "<worksheet><sheetData><row";

test("estimate and both readers agree on the sheets and their order", async () => {
  // Listed out of file order, with a prefix, a hidden sheet, both quotes and both kinds of reference.
  const workbook =
    '<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><x:sheets>' +
    '<x:sheet name=\'Q&#38;A "&#x41;"\' sheetId="2" state="hidden" r:id="rId2"/>' +
    '<x:sheet name="Bob\'s &lt;plan&gt;" sheetId="1" r:id="rId1"/>' +
    "</x:sheets></x:workbook>";
  const names = ['Q&A "A"', "Bob's <plan>"];
  const cases: [Record<string, string | undefined>, string[]][] = [
    [{}, []],
    [{ "xl/worksheets/sheet1.xml": damaged }, ["cell_formats_ignored", "sheet_failed"]],
    [{ "xl/worksheets/sheet1.xml": undefined }, ["cell_formats_ignored", "sheet_failed"]],
  ];
  for (const [changes, warnings] of cases) {
    const bytes = budgetWith({ "xl/workbook.xml": workbook, ...changes });
    const result = await xlsxConverter.convert(input(bytes, XLSX));
    const doc = toCanonical(result, XLSX, producer);
    assert.deepEqual(
      doc.warnings.map((w) => w.code),
      warnings,
    );
    assert.deepEqual(doc.metadata.properties?.sheets, names);
    assert.equal(doc.anchors[0]?.sheet, names[0]);
    assert.equal((await xlsxConverter.estimate(input(bytes, XLSX))).pages, names.length);
  }
});

test("a workbook whose sheets all fail still lists them", async () => {
  const bytes = budgetWith({
    "xl/worksheets/sheet1.xml": damaged,
    "xl/worksheets/sheet2.xml": damaged,
  });
  const doc = toCanonical(await xlsxConverter.convert(input(bytes, XLSX)), XLSX, producer);
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["cell_formats_ignored", "sheet_failed", "sheet_failed"],
  );
  assert.deepEqual(doc.metadata.properties?.sheets, ["Budget", "Notes"]);
  assert.equal((await xlsxConverter.estimate(input(bytes, XLSX))).pages, 2);
});

test("a workbook with only a chart sheet has one sheet", async () => {
  const rels = new TextDecoder().decode(
    unzipSync(fixture("budget.xlsx"))["xl/_rels/workbook.xml.rels"],
  );
  const bytes = budgetWith({
    "xl/_rels/workbook.xml.rels": rels.replaceAll('/worksheet"', '/chartsheet"'),
    "xl/worksheets/sheet1.xml": "<chartsheet/>",
    "xl/workbook.xml":
      '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><!-- <sheet name="Old"/> --><sheets><sheet name="A > B_x0021_" sheetId="1" r:id="rId1"/></sheets></workbook>',
  });
  assert.equal((await xlsxConverter.estimate(input(bytes, XLSX))).pages, 1);
});

test("the fallback reader finds a sheet whose name is escaped", async () => {
  const workbook = new TextDecoder().decode(unzipSync(fixture("budget.xlsx"))["xl/workbook.xml"]);
  const bytes = budgetWith({
    "xl/workbook.xml": workbook.replace('name="Budget"', 'name="A > B_x0021_"'),
    "xl/worksheets/sheet2.xml": damaged,
  });
  const doc = toCanonical(await xlsxConverter.convert(input(bytes, XLSX)), XLSX, producer);
  assert.deepEqual(doc.metadata.properties?.sheets, ["A > B!", "Notes"]);
  assert.equal(doc.anchors[0]?.sheet, "A > B!");
});

test("estimate fails on an empty or unreadable workbook", async () => {
  const empty =
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets/></workbook>';
  for (const [changes, message] of [
    [{ "xl/workbook.xml": empty }, "the workbook lists no sheets"],
    [{ "xl/workbook.xml": undefined }, "the workbook could not be read"],
    [{ "xl/workbook.xml": "<workbook><sheets" }, "the workbook could not be read"],
    [{ "xl/_rels/workbook.xml.rels": undefined }, "the workbook could not be read"],
    [{ "xl/sharedStrings.xml": "<sst><si" }, "the workbook could not be read"],
    [{ "xl/styles.xml": "<styleSheet><cellXfs" }, "the workbook could not be read"],
  ] as [Record<string, string | undefined>, string][]) {
    await assert.rejects(xlsxConverter.estimate(input(budgetWith(changes), XLSX)), {
      code: "convert_failed",
      message,
    });
  }
});

/** budget.xlsx with its first sheet and styles replaced; the sheet is hidden, and so are row 3 and column B. */
function formattedWorkbook(cells: string): Uint8Array {
  const parts = unzipSync(fixture("budget.xlsx"));
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const formats = [
    "&quot;$&quot;#,##0.00",
    "0.0%",
    "00000",
    "h:mm",
    "[h]:mm:ss",
    "yyyy-mm-dd",
    "#,##0;-#,##0;",
  ];
  parts["xl/styles.xml"] = strToU8(
    `<styleSheet ${ns}><numFmts count="${formats.length}">${formats
      .map((code, i) => `<numFmt numFmtId="${200 + i}" formatCode="${code}"/>`)
      .join("")}</numFmts><fonts count="1"><font/></fonts><fills count="1"><fill/></fills>` +
      `<borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>` +
      `<cellXfs count="${formats.length + 1}"><xf numFmtId="0"/>${formats
        .map((_, i) => `<xf numFmtId="${200 + i}" applyNumberFormat="1"/>`)
        .join("")}</cellXfs></styleSheet>`,
  );
  parts["xl/worksheets/sheet1.xml"] = strToU8(
    `<worksheet ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<cols><col hidden="1" min="2" max="2"/></cols><sheetData>${cells}</sheetData>` +
      `<hyperlinks><hyperlink ref="A3" r:id="rId1"/></hyperlinks></worksheet>`,
  );
  parts["xl/worksheets/_rels/sheet1.xml.rels"] = strToU8(
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/spec" TargetMode="External"/></Relationships>',
  );
  const workbook = new TextDecoder().decode(parts["xl/workbook.xml"]);
  parts["xl/workbook.xml"] = strToU8(
    workbook.replace('<sheet name="Budget"', '<sheet state="hidden" name="Budget"'),
  );
  return zipSync(parts);
}

test("cells read as shown, links and hidden content are kept, blank formulas are counted", async () => {
  const bytes = formattedWorkbook(
    '<row r="2"><c r="A2" s="1"><v>1234567.891</v></c><c r="B2" s="2"><v>0.1234</v></c><c r="C2" s="3"><v>2134</v></c></row>' +
      '<row r="3" hidden="1"><c r="A3" t="inlineStr"><is><t>Spec</t></is></c><c r="B3" s="4"><v>0.385416666666667</v></c><c r="C3" s="5"><v>1.75</v></c></row>' +
      '<row r="4"><c r="A4" t="e"><f>1/0</f><v>#DIV/0!</v></c><c r="B4" s="6"><v>46095</v></c><c r="C4"><f>SUM(A2:B2)</f><v></v></c></row>',
  );
  const doc = toCanonical(await xlsxConverter.convert(input(bytes, XLSX)), XLSX, producer);
  assert.equal(
    doc.markdown.slice(0, doc.markdown.indexOf("\n\n## Notes")),
    [
      "## Budget",
      "",
      "| \\$1,234,567.89 | 12.3% | 02134 |",
      "| - | - | - |",
      "| [Spec](https://example.com/spec) | 09:15:00 | 42:00:00 |",
      "| #DIV/0! | 2026-03-14 | |",
    ].join("\n"),
  );
  assert.deepEqual(doc.anchors[0], { id: "a1", sheet: "Budget", range: "A2:C4" });
  assert.deepEqual(doc.metadata.properties?.hiddenSheets, ["Budget"]);
  assert.deepEqual(
    doc.warnings.map((w) => [w.code, w.anchor]),
    [
      ["hidden_text_kept", "a1"],
      ["formula_not_cached", "a1"],
    ],
  );
});

test("formulas without a result at the edge of the table keep the other cells in place", async () => {
  const none = (ref: string) => `<c r="${ref}"><f>1+1</f><v></v></c>`;
  const read = async (cells: string) => {
    const bytes = formattedWorkbook(cells);
    const doc = toCanonical(await xlsxConverter.convert(input(bytes, XLSX)), XLSX, producer);
    const end = doc.markdown.indexOf("\n\n## Notes");
    return [
      doc.markdown.slice("## Budget\n\n".length, end),
      doc.anchors[0],
      doc.warnings.filter((w) => w.code === "formula_not_cached").length,
    ];
  };
  assert.deepEqual(
    await read(
      `<row r="1">${none("A1")}</row><row r="3"><c r="B3"><v>7</v></c>${none("D3")}</row><row r="4">${none("B4")}</row>`,
    ),
    [
      "| | | | |\n| - | - | - | - |\n| | | | |\n| | 7 | | |\n| | | | |",
      { id: "a1", sheet: "Budget", range: "A1:D4" },
      1,
    ],
  );
  assert.deepEqual(await read(`<row r="2">${none("B2")}</row>`), [
    "| |\n| - |",
    { id: "a1", sheet: "Budget", range: "B2:B2" },
    1,
  ]);
});

const unformatted = (doc: { warnings: { code: string }[] }) =>
  doc.warnings.some((w) => w.code === "cell_formats_ignored");

test("cells that show nothing at the end of a sheet do not cost the workbook its formats", async () => {
  const read = async (cells: string) => {
    const bytes = formattedWorkbook(cells);
    return toCanonical(await xlsxConverter.convert(input(bytes, XLSX)), XLSX, producer);
  };
  const row = '<row r="2"><c r="A2" s="1"><v>1200.5</v></c><c r="B2" s="2"><v>0.1234</v></c></row>';
  const nothing = {
    space: '<c r="B9" t="inlineStr"><is><t xml:space="preserve"> </t></is></c>',
    "blank formula result": '<c r="B9" t="str"><f>A1</f><v xml:space="preserve"> </v></c>',
    "number its format hides": '<c r="B9" s="7"><v>0</v></c>',
  };
  for (const [what, cell] of Object.entries(nothing)) {
    const doc = await read(`${row}<row r="9">${cell}</row>`);
    assert.match(
      doc.markdown,
      /^## Budget\n\n\| \\\$1,200\.50 \| 12\.3% \|\n\| - \| - \|\n\n/,
      what,
    );
    assert.equal(doc.anchors[0]?.range, "A2:B2", what);
    assert.ok(!unformatted(doc), what);
    // With nothing else on the sheet it is empty, and the next sheet keeps its own table.
    const empty = await read(`<row r="9">${cell}</row>`);
    assert.match(empty.markdown, /^## Budget\n\n## Notes\n\n\|/, what);
    assert.ok(!unformatted(empty), what);
  }
});

test("a blank shared string at the end of the only sheet is left out", async () => {
  const parts = unzipSync(
    formattedWorkbook(
      '<row r="1"><c r="A1" s="2"><v>0.5</v></c></row><row r="3"><c r="C3" t="s"><v>1</v></c></row>',
    ),
  );
  const text = (name: string) => new TextDecoder().decode(parts[name]);
  parts["xl/sharedStrings.xml"] = strToU8(
    '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Word</t></si><si><r><t xml:space="preserve"> </t></r><r><t>&#160;</t></r></si></sst>',
  );
  parts["xl/workbook.xml"] = strToU8(
    text("xl/workbook.xml").replace(/<sheet [^>]*name="Notes"[^>]*\/>/, ""),
  );
  const doc = await xlsxConverter.convert(input(zipSync(parts), XLSX));
  assert.ok(!unformatted(doc));
  const { markdown } = toCanonical(doc, XLSX, producer);
  assert.match(markdown, /50\.0%/);
});

test("a table stays on its own sheet and rows when others show nothing, and lost content is noticed", async () => {
  // In this workbook style 7 hides zeros, and style 1 is a currency.
  const read = async (first: string, second: string) => {
    const parts = unzipSync(formattedWorkbook(first));
    parts["xl/worksheets/sheet2.xml"] = strToU8(
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${second}</sheetData></worksheet>`,
    );
    const doc = await xlsxConverter.convert(input(zipSync(parts), XLSX));
    const { markdown, anchors } = toCanonical(doc, XLSX, producer);
    return { markdown, ranges: anchors.map((a) => `${a.sheet}!${a.range}`), raw: unformatted(doc) };
  };
  const zero = (ref: string) => `<c r="${ref}" s="7"><v>0</v></c>`;
  const money = (ref: string, n: number) => `<c r="${ref}" s="1"><v>${n}</v></c>`;
  const sales = `<row r="1">${money("A1", 7)}</row><row r="2">${money("A2", 8)}</row>`;
  const other = await read(`<row r="1">${zero("A1")}</row>`, sales);
  assert.equal(other.markdown, "## Budget\n\n## Notes\n\n| \\$7.00 |\n| - |\n| \\$8.00 |\n");
  assert.deepEqual([other.ranges, other.raw], [["Notes!A1:A2"], false]);
  const leading = await read(
    `<row r="1">${zero("A1")}</row><row r="2">${money("A2", 5)}</row>`,
    sales,
  );
  assert.match(leading.markdown, /^## Budget\n\n\| \|\n\| - \|\n\| \\\$5\.00 \|\n/);
  assert.deepEqual([leading.ranges, leading.raw], [["Budget!A1:A2", "Notes!A1:A2"], false]);
  // Damage in the first sheet ends its reading there.
  const damagedRows = `<row r="1">${money("A1", 1)}</row></row><row r="3">${money("A3", 3)}</row>`;
  assert.equal((await read(damagedRows, sales)).raw, true);
  // A cell whose place or value is written in an unusual way is never dropped in silence.
  for (const cell of [
    '<c t="inlineStr"><is><t>VISIBLE</t></is></c>',
    '<c r="b1" t="inlineStr"><is><t>VISIBLE</t></is></c>',
    '<c r="B1" t="inlineStr"><is><t><![CDATA[VISIBLE]]></t></is></c>',
  ]) {
    const odd = await read(
      `<row r="1">${money("A1", 1)}${cell}</row><row r="9">${zero("A9")}</row>`,
      sales,
    );
    assert.equal(odd.raw, true, cell);
  }
  const slash = '<c r="B1" t="inlineStr"><is><t q="a/b">VISIBLE</t></is></c>';
  const kept = await read(
    `<row r="1">${money("A1", 1)}${slash}</row><row r="9">${zero("A9")}</row>`,
    sales,
  );
  assert.match(kept.markdown, /\$1\.00 \| VISIBLE \|/);
  const placed = await read(
    `<row r="1">${zero("A1")}</row>`,
    '<row><c t="inlineStr"><is><t>NOR</t></is></c></row>',
  );
  assert.doesNotMatch(placed.markdown, /## Budget\s+\| NOR/);
  // Without its place a formula that has no result takes no part.
  const placeless = await read("<row><c><f>1+1</f></c></row>", sales);
  assert.deepEqual([placeless.ranges, placeless.raw], [["Notes!A1:A2"], false]);
});
