import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ConverterInput } from "../../src/converter.ts";
import { pdfConverter } from "../../src/converters/pdf.ts";
import { ConvertError } from "../../src/errors.ts";
import { canonicalDocumentSchema } from "../../src/index.ts";
import { defaultLimits } from "../../src/limits.ts";
import { toCanonical } from "../../src/serialize.ts";
import { validate } from "../support/json-schema.ts";

const input = (file: string): ConverterInput => ({
  bytes: new Uint8Array(readFileSync(new URL(`../fixtures/pdf/${file}`, import.meta.url))),
  mediaType: "application/pdf",
  hints: {},
  limits: defaultLimits,
  depth: 0,
});

const run = async (file: string) => {
  const result = await pdfConverter.convert(input(file));
  const doc = toCanonical(result, "application/pdf", {
    name: "@clockgrove/groveconvert",
    version: "0.0.0",
    converter: "pdf",
  });
  return { result, doc };
};

test("the engine is available", async () => {
  assert.equal(await pdfConverter.available(), true);
});

test("report.pdf converts to markdown anchored by page", async () => {
  const { doc } = await run("report.pdf");
  assert.equal(
    doc.markdown,
    "## Quarterly report\n\n## Revenue grew steadily across all regions.\n\nCosts stayed flat while headcount held steady.\n",
  );
  assert.deepEqual(doc.anchors, [
    { id: "a1", page: 1 },
    { id: "a2", page: 2 },
  ]);
  const slices = doc.segments.map((s) => [s.anchors, doc.markdown.slice(s.start, s.end)]);
  assert.deepEqual(slices, [
    [["a1"], "## Quarterly report\n\n## Revenue grew steadily across all regions."],
    [["a2"], "Costs stayed flat while headcount held steady."],
  ]);
  assert.deepEqual(doc.metadata, {
    mediaType: "application/pdf",
    title: "Quarterly report",
    authors: ["Ada Lovelace"],
    created: "2024-01-15T10:30:00+01:00",
    modified: "2024-02-01T08:00:00Z",
    pageCount: 2,
    properties: { subject: "Finance", creator: "make.ts" },
  });
  assert.deepEqual(doc.warnings, []);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("scanned.pdf warns that its page needs OCR", async () => {
  const { doc } = await run("scanned.pdf");
  assert.equal(doc.markdown, "");
  assert.deepEqual(doc.anchors, [{ id: "a1", page: 1 }]);
  assert.deepEqual(doc.warnings, [
    { code: "needs_ocr", message: "page 1 has no text layer; its text needs OCR", anchor: "a1" },
  ]);
  assert.equal(doc.metadata.pageCount, 1);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("js.pdf converts its text and ignores the script", async () => {
  const { doc } = await run("js.pdf");
  assert.equal(doc.markdown, "Hello from a page with a script.\n");
  assert.deepEqual(doc.warnings, [
    {
      code: "active_content_ignored",
      message: "the PDF carries active content (/JS, /JavaScript, /OpenAction) which was ignored",
    },
  ]);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("encrypted.pdf is refused", async () => {
  await assert.rejects(pdfConverter.convert(input("encrypted.pdf")), (e: unknown) => {
    assert.ok(e instanceof ConvertError);
    assert.equal(e.code, "input_refused");
    assert.equal(e.details.reason, "encrypted");
    return true;
  });
});

test("estimate counts pages without converting", async () => {
  assert.deepEqual(await pdfConverter.estimate(input("report.pdf")), {
    mediaType: "application/pdf",
    bytes: input("report.pdf").bytes.byteLength,
    pages: 2,
    pagesExact: true,
  });
});
