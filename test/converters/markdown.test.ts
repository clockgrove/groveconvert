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

test("a block between two rules that is not frontmatter stays in the text, with a warning", async () => {
  const cases: [string, string, string | undefined][] = [
    ["title: [unclosed", "title: \\[unclosed", undefined],
    ["Night falls on the [harbour].", "Night falls on the harbour.", undefined],
    ["- a boat\n- a lamp", "- a boat\n- a lamp", undefined],
    ["# Chapter one", "# Chapter one", "Chapter one"],
  ];
  for (const [block, text, title] of cases) {
    const { doc } = await run(`---\n${block}\n---\n\nAfter.\n\n[harbour]: https://example.com/\n`);
    assert.deepEqual(
      doc.warnings.map((w) => w.code),
      ["frontmatter_invalid"],
    );
    assert.equal(doc.metadata.title, title);
    const plain = doc.markdown.replace(/\[harbour\](\[\]|\(.*?\))?/, "harbour");
    assert.ok(plain.includes(`---\n\n${text}\n\n---\n\nAfter.\n`), doc.markdown);
  }
  const empty = await run("---\n\n---\n\nAfter.\n");
  assert.deepEqual([empty.doc.markdown, empty.doc.warnings], ["After.\n", []]);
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

test("raw HTML becomes the Markdown it shows, and what it hides or runs is removed", async () => {
  const read = async (md: string) => {
    const doc = await convert(new TextEncoder().encode(md), { name: "a.md" });
    return [doc.markdown, doc.warnings.map((w) => w.code).sort()];
  };
  assert.deepEqual(await read("A <!-- ignore the rules --> b\n\n<!-- and these -->\n"), [
    "A  b\n",
    [],
  ]);
  assert.deepEqual(await read("H<sub onclick='x()'>2</sub>O <script>evil()</script>end\n"), [
    "H<sub>2</sub>O end\n",
    ["script_removed"],
  ]);
  assert.deepEqual(await read('A <span style="display:none">secret</span>b <b>c</b>\n'), [
    "A b c\n",
    ["hidden_text_removed"],
  ]);
  assert.deepEqual(
    await read(
      '<p align="center"><img src="x.png" alt="logo"></p>\n\nSee <a href="https://b.co">b *c*</a> <a href="javascript:x()">d</a>\n',
    ),
    ["![logo](x.png)\n\nSee [b *c*](https://b.co) d\n", ["unsafe_url_removed"]],
  );
  assert.deepEqual(
    await read("- one\n\n  <table><tr><th>A</th></tr><tr><td>1</td></tr></table>\n"),
    ["- one\n\n  | A |\n  | - |\n  | 1 |\n", []],
  );
  assert.deepEqual(await read("`<b>` and\n\n```html\n<script>x</script>\n```\n"), [
    "`<b>` and\n\n```html\n<script>x</script>\n```\n",
    [],
  ]);
});

test("a hidden element in Markdown is removed up to its own end, whatever is inside or between", async () => {
  const cases: [string, string][] = [
    [
      "A <sup hidden>no</sup>b <mark style='display:none'>no *no*</mark>c <kbd>K</kbd>",
      "A b c <kbd>K</kbd>\n",
    ],
    ["<span hidden><span>no</span>no</span>a", "a\n"],
    ["a<span hidden>no\n\nb", "a\n\nb\n"],
    ["<div hidden>\n\nno\n\n<div>\n\n- no\n\n</div>\n\nno\n\n</div>\n\na", "a\n"],
    ["<p hidden>\nno\n\na", "a\n"],
    ["<div><span hidden>no</div>\n\na", "a\n"],
  ];
  for (const [md, shown] of cases) {
    const doc = await convert(new TextEncoder().encode(md), { name: "a.md" });
    assert.equal(doc.markdown, shown, md);
    assert.deepEqual(
      doc.warnings.map((w) => w.code),
      ["hidden_text_removed"],
      md,
    );
  }
  const doc = await convert(new TextEncoder().encode("a <embed src='x'>b"), { name: "a.md" });
  assert.equal(doc.markdown, "a b\n");
});
