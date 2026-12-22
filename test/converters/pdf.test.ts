import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ConverterInput } from "../../src/converter.ts";
import { pdfConverter } from "../../src/converters/pdf.ts";
import { ConvertError } from "../../src/errors.ts";
import { type CanonicalDocument, canonicalDocumentSchema, convert } from "../../src/index.ts";
import { defaultLimits } from "../../src/limits.ts";
import { toCanonical } from "../../src/serialize.ts";
import { validate } from "../support/json-schema.ts";
import { textPdf } from "../support/text-pdf.ts";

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
    leavesMachine: false,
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

test("the word /Encrypt in page text is not encryption: only the trailer's entry is", async () => {
  const report = input("report.pdf");
  const text = Buffer.from(report.bytes).toString("latin1");
  const changed = text.replace("(Quarterly report) Tj", "(See /Encrypt key) Tj");
  assert.notEqual(changed, text);
  // Same length, so the cross-reference offsets stay right.
  assert.equal(changed.length, text.length);
  const result = await pdfConverter.convert({ ...report, bytes: Buffer.from(changed, "latin1") });
  const doc = toCanonical(result, "application/pdf", {
    name: "@clockgrove/groveconvert",
    version: "0.0.0",
    converter: "pdf",
    leavesMachine: false,
  });
  assert.match(doc.markdown, /See \/Encrypt key/);
  const estimate = await pdfConverter.estimate({
    ...report,
    bytes: Buffer.from(changed, "latin1"),
  });
  assert.equal(estimate.pages, 2);
});

const invoice = (i: number) => [
  `Invoice number ${1000 + i}`,
  `Customer ${["Ada", "Bob", "Cyd", "Dee"][i % 4]} ordered item ${i * 7}.`,
  "Payment is due within thirty days of the date on this invoice.",
  `Total for this invoice: ${240 + i} dollars`,
];

/** Each page's text, by the `{ page }` anchor of its blocks. */
function pageTexts(doc: CanonicalDocument): Map<number, string> {
  const out = new Map<number, string>();
  for (const s of doc.segments) {
    for (const id of s.anchors) {
      const a = doc.anchors.find((x) => x.id === id);
      if (a && "page" in a && a.page !== undefined) {
        out.set(a.page, `${out.get(a.page) ?? ""}${doc.markdown.slice(s.start, s.end)}\n`);
      }
    }
  }
  return out;
}

test("lines that repeat across pages stay on every page", async () => {
  for (const count of [3, 4, 200]) {
    const doc = await convert(textPdf(Array.from({ length: count }, (_, i) => invoice(i))), {
      converter: "pdf",
    });
    const pages = pageTexts(doc);
    assert.equal(pages.size, count);
    for (const [page, text] of pages) {
      const got = text.replace(/\s+/g, " ");
      for (const line of invoice(page - 1)) assert.ok(got.includes(line), `${page}: ${line}`);
    }
    assert.deepEqual(doc.warnings, []);
  }
});

test("a file too long to read again says how much may be missing", async () => {
  const filler = Array.from(
    { length: 28 },
    (_, i) => `Clause ${i} ${"lorem ipsum dolor sit amet ".repeat(3)}`,
  );
  const page = (i: number) => [...invoice(i), ...filler.map((l) => `${l}${i}`)];
  const long = await convert(textPdf(Array.from({ length: 300 }, (_, i) => page(i))), {
    converter: "pdf",
  });
  const [warning] = long.warnings;
  assert.equal(warning?.code, "repeated_text_dropped");
  assert.match(warning.message, /^about \d+ words/);
});

test("repeated lines survive a page selection, and lines repeated on one page are kept", async () => {
  const file = textPdf(Array.from({ length: 9 }, (_, i) => invoice(i)));
  const doc = await convert(file, { converter: "pdf", pages: "2,5-7" });
  assert.deepEqual([...pageTexts(doc).keys()], [2, 5, 6, 7]);
  assert.equal(doc.markdown.match(/Payment is due/g)?.length, 4);
  const same = await convert(
    textPdf([["Yes.", "No.", "Yes.", "No.", "Yes."], ["Yes."], ["Yes."]]),
    {
      converter: "pdf",
    },
  );
  assert.equal(same.markdown.match(/Yes\./g)?.length, 5);
});
