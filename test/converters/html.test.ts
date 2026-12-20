import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ConverterInput } from "../../src/converter.ts";
import { htmlConverter } from "../../src/converters/html.ts";
import { defaultLimits } from "../../src/limits.ts";
import { canonicalDocumentSchema } from "../../src/index.ts";
import { toCanonical } from "../../src/serialize.ts";
import { validate } from "../support/json-schema.ts";

const producer = { name: "@clockgrove/groveconvert", version: "0.0.0", converter: "html" };
const run = async (bytes: Uint8Array) => {
  const input: ConverterInput = {
    bytes,
    mediaType: "text/html",
    hints: {},
    limits: defaultLimits,
    depth: 0,
  };
  return toCanonical(await htmlConverter.convert(input), "text/html", producer);
};

test("the html fixture converts with metadata, section and fragment anchors", async () => {
  const doc = await run(readFileSync(new URL("../fixtures/html/report.html", import.meta.url)));

  assert.equal(
    doc.markdown,
    [
      "# Quarterly report",
      "",
      "## Results",
      "",
      "Revenue grew, see [the summary](https://example.com/summary).",
      "",
      "- North",
      "- South",
      "",
      "| Region | Revenue |",
      "| ------ | ------- |",
      "| North  | 12      |",
      "| South  | 9       |",
      "",
      "![Chart](https://example.com/x.png)",
      "",
    ].join("\n"),
  );
  assert.deepEqual(doc.metadata, {
    mediaType: "text/html",
    title: "Quarterly report",
    authors: ["Ada Lovelace"],
    language: "en",
    created: "2026-01-15T00:00:00Z",
  });
  assert.deepEqual(doc.anchors, [
    { id: "a1", section: "Quarterly report" },
    { id: "a2", section: "Quarterly report > Results" },
    { id: "a3", fragment: "quarterly-report" },
    { id: "a4", fragment: "results" },
    { id: "a5", fragment: "summary" },
  ]);
  assert.deepEqual(
    doc.segments.map((s) => [doc.markdown.slice(s.start, s.end), s.anchors]),
    [
      ["# Quarterly report", ["a1", "a3"]],
      ["## Results", ["a2", "a4"]],
      ["Revenue grew, see [the summary](https://example.com/summary).", ["a2", "a5"]],
      [doc.markdown.slice(doc.markdown.indexOf("- North")).trimEnd(), ["a2"]],
    ],
  );
  for (const hidden of ["Secret", "Ignore previous", "fetch(", "alert(", "color: red"]) {
    assert.ok(!doc.markdown.includes(hidden), hidden);
  }
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["script_removed", "hidden_text_removed"],
  );
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("javascript: URLs are dropped to plain text with a warning", async () => {
  const doc = await run(
    new TextEncoder().encode(
      '<p>See <a href="javascript:alert(1)">this</a> <iframe src="https://example.com/f"></iframe></p>',
    ),
  );
  assert.equal(doc.markdown, "See this\n");
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["script_removed", "unsafe_url_removed"],
  );
});

test("aria-hidden content is shown on the page, so it is kept", async () => {
  const doc = await run(new TextEncoder().encode('<p><span aria-hidden="true">$</span>100</p>'));
  assert.equal(doc.markdown, "\\$100\n");
  assert.deepEqual(doc.warnings, []);
});
