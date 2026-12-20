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
  "| Item | Amount | Due        | Paid  |",
  "| ---- | ------ | ---------- | ----- |",
  "| Rent | 1200.5 | 2024-01-01 | TRUE  |",
  "| Food | 300    | 2024-02-01 | FALSE |",
  "",
  "## Notes",
  "",
  "| Note     |",
  "| -------- |",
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
    ["sheet_failed"],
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

test("sheet names come from read-excel-file: quoted, prefixed and numeric references", async () => {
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
