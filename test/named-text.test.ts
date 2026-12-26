import assert from "node:assert/strict";
import { test } from "node:test";
import { convert } from "../src/convert.ts";
import { textConverter } from "../src/converters/text.ts";
import { estimate } from "../src/estimate.ts";
import { markdownToText } from "../src/plain.ts";
import { buildDocx } from "./support/office-fixtures.ts";
import { textPdf } from "./support/text-pdf.ts";

const samples = [
  "{\\rtf1\\ansi Hello hinges} is the smallest RTF file.",
  "{\\rtf1 is on the hinges}",
  "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj shows an object.",
];
const declarations = [
  { converter: "text", hints: { mediaType: "text/plain" } },
  { converter: "markdown", hints: { mediaType: "text/markdown" } },
];

test("convert preserves the whole sample and the named text type", async () => {
  for (const options of declarations) {
    for (const source of samples) {
      const doc = await convert(Buffer.from(source), options);
      assert.equal(doc.metadata.mediaType, options.hints.mediaType);
      assert.equal(
        markdownToText(doc.markdown).replaceAll("\n", " "),
        source.replaceAll("\n", " "),
      );
    }
  }
});

test("estimate respects the same text declarations as convert", async () => {
  for (const options of declarations) {
    for (const source of samples) {
      const bytes = Buffer.from(source);
      const result = await estimate(bytes, options);
      assert.equal(result.mediaType, options.hints.mediaType);
      assert.equal(result.bytes, bytes.length);
    }
  }
});

test("binary inputs keep their type in errors from both operations", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const lines = Array.from({ length: 10 }, (_, i) => `Line ${i}`);
  const pdf = textPdf([lines], { compress: true });
  assert.equal(pdf.includes(0), false);
  for (const [bytes, mediaType] of [
    [buildDocx(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    [png, "image/png"],
    [pdf, "application/pdf"],
    [textPdf([lines], { compress: true, padding: 8192 }), "application/pdf"],
  ] as const) {
    for (const options of declarations) {
      for (const run of [convert, estimate]) {
        await assert.rejects(run(bytes, options), {
          code: "converter_missing",
          details: { converter: options.converter, mediaType },
        });
      }
    }
  }
});

test("automatic detection recognizes PDF and RTF despite text hints", async () => {
  for (const [bytes, type] of [
    [textPdf([["Hello hinges"]]), "application/pdf"],
    [Buffer.from("{\\rtf1\\ansi Hello hinges}"), "application/rtf"],
  ] as const) {
    for (const { hints } of declarations) {
      assert.equal((await estimate(bytes, { hints })).mediaType, type);
      assert.equal((await convert(bytes, { hints })).metadata.mediaType, type);
    }
  }
});

test("only an explicitly named converter accepting the hint overrides the extension", async () => {
  const bytes = Buffer.from("{}");
  const options = {
    converters: [{ ...textConverter, id: "custom" }],
    name: "note.json",
    hints: { mediaType: "Text/Plain; charset=utf-8" },
  };
  assert.equal((await estimate(bytes, options)).mediaType, "application/json");
  for (const converter of ["text", "custom"]) {
    const named = { ...options, converter };
    assert.equal((await estimate(bytes, named)).mediaType, "text/plain");
    assert.equal((await convert(bytes, named)).metadata.mediaType, "text/plain");
  }
  assert.equal(
    (
      await estimate(bytes, {
        ...options,
        converter: "text",
        hints: { mediaType: "text/markdown" },
      })
    ).mediaType,
    "application/json",
  );
});

test("a stray control character does not turn a named text into the format it opens like", async () => {
  for (const options of declarations) {
    for (const opening of ["BM", "ID3", "%PDF-1.7"]) {
      const bytes = Buffer.from(
        `${opening} sales rose, a bell \u0007 rang, and more words follow.`,
      );
      const doc = await convert(bytes, options);
      assert.equal(doc.metadata.mediaType, options.hints.mediaType);
      assert.ok(doc.markdown.startsWith(opening));
    }
  }
});
