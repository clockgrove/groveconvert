import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { convert } from "../../src/convert.ts";
import { defaultLimits } from "../../src/limits.ts";
import { toCanonical } from "../../src/serialize.ts";
import { canonicalDocumentSchema } from "../../src/schema.ts";
import { csvConverter } from "../../src/converters/csv.ts";
import { validate } from "../support/json-schema.ts";

const producer = {
  name: "@clockgrove/groveconvert",
  version: "0.0.0",
  converter: "csv",
  leavesMachine: false,
};
const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../fixtures/csv/${name}`, import.meta.url)));
const input = (bytes: Uint8Array, mediaType: string, name?: string) => ({
  bytes,
  mediaType,
  name,
  hints: {},
  limits: defaultLimits,
  depth: 0,
});

test("csv fixture: markdown, anchors, segments, schema", async () => {
  const mediaType = "text/csv";
  const result = await csvConverter.convert(
    input(fixture("regions.csv"), mediaType, "regions.csv"),
  );
  const doc = toCanonical(result, mediaType, producer);
  assert.equal(
    doc.markdown,
    [
      "| Region | Revenue |",
      "| - | - |",
      "| North | 12 |",
      "| South | 9 |",
      "| East, West | 7 |",
      "",
    ].join("\n"),
  );
  assert.deepEqual(doc.anchors, [{ id: "a1", sheet: "regions", range: "A1:B4" }]);
  assert.deepEqual(
    doc.segments.map((s) => [doc.markdown.slice(s.start, s.end), s.anchors]),
    [[doc.markdown.trimEnd(), ["a1"]]],
  );
  assert.deepEqual(doc.warnings, []);
  assert.deepEqual(doc.metadata, { mediaType });
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("tsv fixture: markdown and anchor", async () => {
  const mediaType = "text/tab-separated-values";
  const result = await csvConverter.convert(
    input(fixture("regions.tsv"), mediaType, "regions.tsv"),
  );
  const doc = toCanonical(result, mediaType, { ...producer });
  assert.equal(
    doc.markdown,
    ["| Region | Revenue |", "| - | - |", "| North | 12 |", "| South | 9 |", ""].join("\n"),
  );
  assert.deepEqual(doc.anchors, [{ id: "a1", sheet: "regions", range: "A1:B3" }]);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("ragged rows are padded, wide ranges use two-letter columns, BOM and missing name", async () => {
  const wide = Array.from({ length: 27 }, (_, i) => `c${i}`).join(",");
  const bytes = new TextEncoder().encode(`\uFEFFa\n${wide}\n`);
  const result = await csvConverter.convert(input(bytes, "text/csv"));
  assert.deepEqual(result.anchors, [{ id: "a1", sheet: "Sheet1", range: "A1:AA2" }]);
  const doc = toCanonical(result, "text/csv", producer);
  assert.ok(doc.markdown.startsWith("| a "));
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("parse errors are warnings", async () => {
  const result = await csvConverter.convert(
    input(new TextEncoder().encode('a,b\n"x,1\n'), "text/csv", "bad.csv"),
  );
  assert.ok(result.warnings.length > 0);
  assert.ok(result.warnings.every((w) => w.code === "csv_parse_error"));
});

test("estimate counts rows", async () => {
  assert.deepEqual(await csvConverter.estimate(input(fixture("regions.csv"), "text/csv")), {
    mediaType: "text/csv",
    bytes: fixture("regions.csv").byteLength,
    pages: 1,
    pagesExact: false,
  });
});

test("text is decoded as decodeText does: the encoding hint, then UTF-8, then windows-1252", async () => {
  const bytes = new TextEncoder().encode("name,city\nJos\u00e9,Z\u00fcrich\n");
  const cp1252 = Uint8Array.from("name,city\nJos\u00e9,Z\u00fcrich\n", (c) => c.charCodeAt(0));
  for (const [data, hints] of [
    [bytes, {}],
    [cp1252, {}],
    [cp1252, { encoding: "windows-1252" }],
  ] as const) {
    const doc = toCanonical(
      await csvConverter.convert({ ...input(data, "text/csv"), hints }),
      "text/csv",
      producer,
    );
    assert.match(doc.markdown, /\| Jos\u00e9 \| Z\u00fcrich \|/);
  }
  const latin2 = Uint8Array.from([0x61, 0x0a, 0xb1]);
  const hinted = toCanonical(
    await csvConverter.convert({ ...input(latin2, "text/csv"), hints: { encoding: "iso-8859-2" } }),
    "text/csv",
    producer,
  );
  assert.match(hinted.markdown, /\u0105/);
});

test("blank lines count in the range, so it names the rows the text is on", async () => {
  const text = "\nRegion,Revenue\nNorth,12\n\nSouth,9\n\n";
  const doc = await convert(new TextEncoder().encode(text), { name: "r.csv" });
  assert.deepEqual(doc.anchors, [{ id: "a1", sheet: "r", range: "A2:B5" }]);
  assert.equal(doc.markdown, "| Region | Revenue |\n| - | - |\n| North | 12 |\n| South | 9 |\n");
});

test("one long cell does not widen every row", async () => {
  const text = `a,b\n${"x".repeat(5000)},1\n${"y,2\n".repeat(1000)}`;
  const doc = await convert(new TextEncoder().encode(text), { name: "wide.csv" });
  assert.ok(doc.markdown.length < 3 * text.length);
});

test("a table with more rows than a call takes arguments converts", async () => {
  const rows = 150_000;
  const bytes = new TextEncoder().encode(`a\n${"1\n".repeat(rows)}`);
  const result = await csvConverter.convert({
    bytes,
    mediaType: "text/csv",
    hints: {},
    limits: defaultLimits,
    depth: 0,
  });
  assert.deepEqual(result.anchors, [{ id: "a1", sheet: "Sheet1", range: `A1:A${rows + 1}` }]);
});

test("a CSV is split where its author split it", async () => {
  const cases: [string, string][] = [
    ["a;b\n1,5;2", "A1:B2"],
    ["a;b\n1,5;2,5\n3,5;4,5\n5,5;6,5", "A1:B4"],
    ["1,5;2,5\n3,5;4,5", "A1:B2"],
    ["name;price;note\nTea;2,50;hot, sweet\nMilk;1,20;", "A1:C3"],
    ["a\tb\n1,5\t2\n3,4\t5,6", "A1:B3"],
    ["a|b|c\n1,5|2;3|4\n5|6|7", "A1:C3"],
    ['a,b\n"x;y;z",1\n"x;y;z",2', "A1:B3"],
    ["a,b\nx;y,1\nz,2", "A1:B3"],
    ["1,2,3\n4,5,6", "A1:C2"],
    ["Report of May\n\na;b;c\n1,5;2;3\n4,5;5;6", "A1:C5"],
    ["name\nAna\nBo", "A1:A3"],
    ["name\nAna; the first\nBo\nCai", "A1:A4"],
  ];
  for (const [text, range] of cases) {
    const doc = await convert(new TextEncoder().encode(text), { name: "a.csv" });
    assert.equal(doc.anchors[0]?.range, range, text);
    assert.deepEqual(doc.warnings, [], text);
  }
  const doc = await convert(new TextEncoder().encode("a;b\n1,5;2"), { name: "a.csv" });
  assert.match(doc.markdown, /\| 1,5 \| 2 \|/);
});
