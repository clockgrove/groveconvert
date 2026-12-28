import assert from "node:assert/strict";
import { test } from "node:test";
import { convert, estimate } from "../src/index.ts";
import { damagedPdf } from "./support/damaged-pdf.ts";

test("damaged PDF keeps the last readable page in open and explicit selections", async () => {
  const file = damagedPdf(2);
  for (const pages of ["1-", "3"]) {
    const doc = await convert(file, { pages });
    assert.match(doc.markdown, /Movers/);
    assert.equal(doc.metadata.pageCount, 3);
    assert.ok(!doc.warnings.some((w) => w.code === "needs_ocr"));
  }
});

test("damaged PDF counts the failed final page against maxPages", async () => {
  const file = damagedPdf(3);
  assert.equal((await estimate(file)).pages, 3);
  await assert.rejects(convert(file, { pages: "2-", limits: { maxPages: 1 } }), {
    code: "input_refused",
    details: { limit: "maxPages" },
  });
});

test("damaged PDF reports a failed final page separately from converted pages", async () => {
  const doc = await convert(damagedPdf(3), { pages: "2-" });
  const failure = doc.warnings.find((w) => w.code === "page_failed");
  assert.equal(doc.anchors.find((a) => a.id === failure?.anchor)?.page, 3);
  assert.equal(
    doc.warnings.find((w) => w.code === "pages_selected")?.message,
    "Converted only 2 of 3 pages, slides or sheets, as asked.",
  );
});
