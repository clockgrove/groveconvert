import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ConverterInput } from "../../src/converter.ts";
import { htmlConverter } from "../../src/converters/html.ts";
import { defaultLimits } from "../../src/limits.ts";
import { canonicalDocumentSchema } from "../../src/index.ts";
import { toCanonical } from "../../src/serialize.ts";
import { validate } from "../support/json-schema.ts";

const producer = {
  name: "@clockgrove/groveconvert",
  version: "0.0.0",
  converter: "html",
  leavesMachine: false,
};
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
      "| - | - |",
      "| North | 12 |",
      "| South | 9 |",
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

test("a meta charset of UTF-8 over windows-1256 bytes decodes by detection", async () => {
  const bytes = Uint8Array.from(
    Buffer.from(
      "3c68746d6c3e3c686561643e3c6d65746120636861727365743d225554462d38223e3c2f686561643e3c626f64793e3c703edded20ded1edc920e3e420c7e1ded1ec20dfc7e420e5e4c7df20d1cce120cddfede320eddad1dd20dfe120d4edc120dae420c7e1cdedc7c93c2f703e3c2f626f64793e3c2f68746d6c3e",
      "hex",
    ),
  );
  const doc = await run(bytes);
  assert.match(doc.markdown, /في قرية من القرى كان هناك رجل حكيم/);
});

const convertHtml = (html: string) => run(new TextEncoder().encode(html));

test("blocks and lists in a table cell go on one line and keep their links", async () => {
  const doc = await convertHtml(
    '<table><tr><th>A</th><th>B</th></tr>\n<tr><td><p>One <a href="https://x.example">link</a></p>\n<p>Two</p></td><td><ul>\n<li><b>i</b></li>\n<li>ii</li></ul></td></tr></table>',
  );
  assert.equal(
    doc.markdown,
    "| A | B |\n| - | - |\n| One [link](https://x.example) Two | - **i** - ii |\n",
  );
});

test("a layout table becomes its content, and the data table inside it stays a table", async () => {
  const doc = await convertHtml(
    '<table><tr><td id="main"><h1>Order</h1><p>Hi <b>Ann</b></p><table><tr><th>Item</th></tr><tr><td>Tea</td></tr></table></td></tr></table><table role="presentation"><tr><td>Left</td><td>Right</td></tr></table>',
  );
  assert.equal(
    doc.markdown,
    "# Order\n\nHi **Ann**\n\n| Item |\n| - |\n| Tea |\n\nLeft\n\nRight\n",
  );
  assert.ok(doc.anchors.some((a) => "fragment" in a && a.fragment === "main"));
});

test("a plain single-column table stays a table, and a caption goes above it", async () => {
  const doc = await convertHtml(
    "<table><caption>Table 1. Sales</caption><tr><td>x</td></tr><tr><td>y</td></tr></table>",
  );
  assert.equal(doc.markdown, "Table 1. Sales\n\n| |\n| - |\n| x |\n| y |\n");
});

test("text a style sheet hides is kept with a warning, not said to be removed", async () => {
  const doc = await convertHtml(
    "<style>/* tabs */ .tab, #none { display: none } p { color: red }</style><p>Shown</p><p class='tab'>Second tab</p>",
  );
  assert.equal(doc.markdown, "Shown\n\nSecond tab\n");
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["hidden_text_kept"],
  );
  assert.deepEqual((await convertHtml("<style>.x{display:none}</style><p>Shown</p>")).warnings, []);
});
