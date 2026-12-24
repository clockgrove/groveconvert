import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Converter, convert } from "../src/index.ts";
import { countSelected, formatPages, parsePages } from "../src/pages.ts";

const read = (path: string) => new Uint8Array(readFileSync(new URL(path, import.meta.url)));
const refusal = { code: "invalid_input", details: { option: "pages" } };

test("a selection reads as ranges, and anything else is refused", () => {
  const ranges = parsePages(" 7, 1-3,3,12-");
  assert.equal(formatPages(ranges), "1-3,3,7,12-");
  assert.equal(countSelected(ranges, 14), 7);
  assert.equal(countSelected(ranges, 2), 2);
  assert.equal(formatPages(ranges, 13), "1-3,3,7,12-13");
  for (const bad of ["", "0", "3-1", "a", "1,,2", "-3", "1.5", 3, null]) {
    assert.throws(() => parsePages(bad), { code: "invalid_input" }, String(bad));
  }
});

test("pages picks pages, slides or sheets and keeps the file's own numbers", async () => {
  const cases = [
    ["../benchmark/files/deck.pdf", "page"],
    ["../benchmark/files/invoices-scan.tif", "page"],
    ["../benchmark/files/deck.pptx", "slide"],
    ["../benchmark/files/deck.ppt", "slide"],
    ["../benchmark/files/deck.odp", "slide"],
  ] as const;
  const runs = cases.map(async ([file, key]) => {
    const doc = await convert(read(file), { pages: "2" });
    assert.deepEqual([...new Set(doc.anchors.map((a) => a[key]))], [2], file);
    assert.ok(doc.markdown.trim(), file);
    assert.ok((doc.metadata.pageCount ?? 0) >= 2, file);
    assert.ok(doc.warnings.some((w) => w.code === "pages_selected"));
  });
  await Promise.all(runs);
  const book = await convert(read("fixtures/xlsx/budget.xlsx"), { pages: "2-" });
  assert.deepEqual(
    book.anchors.map((a) => a.sheet),
    ["Notes"],
  );
  assert.match(book.markdown, /^## Notes/);
});

test("a selection counts against maxPages, and one that selects nothing is refused", async () => {
  const deck = read("../benchmark/files/deck.pptx");
  await convert(deck, { pages: "1", limits: { maxPages: 1 } });
  await assert.rejects(convert(deck, { pages: "1-2", limits: { maxPages: 1 } }), {
    code: "input_refused",
  });
  await assert.rejects(convert(deck, { pages: "99" }), { code: "invalid_input" });
  await assert.rejects(convert(read("fixtures/office/report.docx"), { pages: "1" }), refusal);
});

test("a hosted converter that sends the whole file refuses pages before sending", async () => {
  let ran = false;
  const hosted: Converter = {
    id: "hosted",
    revision: "1",
    accepts: ["application/pdf"],
    leavesMachine: true,
    paid: true,
    deterministic: false,
    available: async () => true,
    estimate: async () => ({ mediaType: "application/pdf", bytes: 0, pages: 1, pagesExact: false }),
    convert: async () => {
      ran = true;
      return { tree: { type: "root", children: [] }, anchors: [], warnings: [], assets: [] };
    },
  };
  const options = { converters: [hosted], converter: "hosted", pages: "1" };
  await assert.rejects(convert(read("fixtures/pdf/report.pdf"), options), {
    code: "invalid_input",
  });
  assert.equal(ran, false);
});
