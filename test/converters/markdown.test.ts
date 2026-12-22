import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { convert } from "../../src/convert.ts";
import type { ConverterInput } from "../../src/converter.ts";
import { markdownConverter } from "../../src/converters/markdown.ts";
import { defaultLimits } from "../../src/limits.ts";
import { canonicalDocumentSchema } from "../../src/index.ts";
import { toCanonical } from "../../src/serialize.ts";
import { validate } from "../support/json-schema.ts";

const producer = {
  name: "@clockgrove/groveconvert",
  version: "0.0.0",
  converter: "markdown",
  leavesMachine: false,
};
const input = (bytes: Uint8Array): ConverterInput => ({
  bytes,
  mediaType: "text/markdown",
  hints: {},
  limits: defaultLimits,
  depth: 0,
});
const run = async (text: string) => {
  const result = await markdownConverter.convert(input(new TextEncoder().encode(text)));
  return { result, doc: toCanonical(result, "text/markdown", producer) };
};

test("the markdown fixture converts with metadata and anchors", async () => {
  const bytes = readFileSync(new URL("../fixtures/markdown/report.mdown", import.meta.url));
  const result = await markdownConverter.convert(input(bytes));
  const doc = toCanonical(result, "text/markdown", producer);

  assert.equal(
    doc.markdown,
    [
      "Preface text before any heading.",
      "",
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
      "| - | - |",
      "| North | 12 |",
      "| South | 9 |",
      "",
      "Inline math $x^2$ and a block:",
      "",
      "$$",
      "a + b = c",
      "$$",
      "",
      "```js",
      "console.log(1);",
      "```",
      "",
    ].join("\n"),
  );
  assert.deepEqual(doc.metadata, {
    mediaType: "text/markdown",
    title: "Quarterly report",
    authors: ["Ada Lovelace", "Grace Hopper"],
    created: "2026-01-15T00:00:00Z",
    properties: { team: "finance" },
  });
  assert.deepEqual(doc.anchors, [
    { id: "a1", section: "Quarterly report" },
    { id: "a2", section: "Quarterly report > Results" },
  ]);
  assert.deepEqual(
    doc.segments.map((s) => [doc.markdown.slice(s.start, s.end), s.anchors]),
    [
      ["# Quarterly report", ["a1"]],
      [doc.markdown.slice(doc.markdown.indexOf("## Results")).trimEnd(), ["a2"]],
    ],
  );
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["frontmatter_value_dropped"],
  );
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("invalid frontmatter is a warning, not an error", async () => {
  const { doc } = await run("---\ntitle: [unclosed\n---\n\n# Heading\n");
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["frontmatter_invalid"],
  );
  assert.equal(doc.metadata.title, "Heading");
  assert.equal(doc.markdown, "# Heading\n");
});

test("estimate reports bytes without converting", async () => {
  const est = await markdownConverter.estimate(input(new Uint8Array(6001)));
  assert.deepEqual(est, { mediaType: "text/markdown", bytes: 6001, pages: 3, pagesExact: false });
});

test("URLs that run script are emptied with a warning", async () => {
  const doc = await convert(
    new TextEncoder().encode("[a](JavaScript:alert(1)) and [b](https://example.com)\n"),
    { name: "a.md" },
  );
  assert.equal(doc.markdown, "[a]() and [b](https://example.com)\n");
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["unsafe_url_removed"],
  );
});
