import assert from "node:assert/strict";
import { test } from "node:test";
import type { Paragraph, PhrasingContent, Root, RootContent } from "mdast";
import { AnchorBook, anchorBlock } from "../src/anchors.ts";
import type { ConverterResult } from "../src/converter.ts";
import { canonicalDocumentSchema } from "../src/index.ts";
import { ConvertError, errorCodes, fromErrorRecord, refuse, toErrorRecord } from "../src/errors.ts";
import { defaultLimits, resolveLimits } from "../src/limits.ts";
import { serialize, toCanonical } from "../src/serialize.ts";
import { validate } from "./support/json-schema.ts";

const text = (value: string) => ({ type: "text", value }) as const;
const para = (value: string): Paragraph => ({ type: "paragraph", children: [text(value)] });
const list = (...items: string[]): RootContent => ({
  type: "list",
  ordered: false,
  spread: false,
  children: items.map((i) => ({ type: "listItem", spread: false, children: [para(i)] })),
});

test("the serializer writes the fixed markdown dialect", () => {
  const tree: Root = {
    type: "root",
    children: [
      { type: "heading", depth: 2, children: [text("Title")] },
      {
        type: "paragraph",
        children: [
          { type: "emphasis", children: [text("em")] },
          text(" "),
          { type: "strong", children: [text("strong")] },
          text(" "),
          { type: "link", url: "https://example.org", children: [text("link")] },
          text(" "),
          { type: "inlineMath", value: "x^2" },
        ],
      },
      list("one", "two"),
      {
        type: "table",
        align: [null, null],
        children: [
          {
            type: "tableRow",
            children: [
              { type: "tableCell", children: [text("a")] },
              { type: "tableCell", children: [text("b")] },
            ],
          },
          {
            type: "tableRow",
            children: [
              { type: "tableCell", children: [text("1")] },
              { type: "tableCell", children: [text("2")] },
            ],
          },
        ],
      },
      { type: "code", lang: "js", value: "let a = 1;" },
      { type: "thematicBreak" },
      { type: "math", value: "a+b" },
    ],
  };
  assert.equal(
    serialize(tree).markdown,
    [
      "## Title",
      "",
      "*em* **strong** [link](https://example.org) $x^2$",
      "",
      "- one",
      "- two",
      "",
      "| a | b |",
      "| - | - |",
      "| 1 | 2 |",
      "",
      "```js",
      "let a = 1;",
      "```",
      "",
      "---",
      "",
      "$$",
      "a+b",
      "$$",
      "",
    ].join("\n"),
  );
});

test("segments point at each anchored block's own text", () => {
  const nested: RootContent = {
    type: "blockquote",
    children: [anchorBlock(para("deep"), "a4")],
  };
  const tree: Root = {
    type: "root",
    children: [
      anchorBlock({ type: "heading", depth: 1, children: [text("Head")] }, "a1"),
      anchorBlock(para("first"), "a1"),
      para("loose"),
      anchorBlock(list("x", "y"), "a2"),
      anchorBlock(list("z"), "a3"),
      nested,
      anchorBlock({ type: "code", lang: null, value: "code" }, "a1"),
    ],
  };
  const { markdown, segments } = serialize(tree);
  const texts = segments.map((s) => markdown.slice(s.start, s.end));
  assert.deepEqual(texts, ["# Head\n\nfirst", "- x\n- y", "* z", "> deep", "```\ncode\n```"]);
  assert.deepEqual(
    segments.map((s) => s.anchors),
    [["a1"], ["a2"], ["a3"], ["a4"], ["a1"]],
  );
  assert.ok(!texts.some((t) => t.includes("loose")));
});

test("a long document with adjacent lists is written once, not once per block", () => {
  const children: RootContent[] = [];
  for (let i = 0; i < 4000; i++) {
    children.push(anchorBlock(list(`x${i}`), `a${i}`), anchorBlock(list(`y${i}`), `b${i}`));
  }
  const started = performance.now();
  const { markdown, segments } = serialize({ type: "root", children });
  // Writing it again for each block took minutes.
  assert.ok(performance.now() - started < 10_000);
  assert.equal(segments.length, 8000);
  assert.deepEqual(
    segments.slice(-2).map((s) => markdown.slice(s.start, s.end)),
    ["- x3999", "* y3999"],
  );
});

test("blanks at the ends of a line are dropped, and those beside content stay", () => {
  const strong = (value: string): PhrasingContent => ({ type: "strong", children: [text(value)] });
  const image: PhrasingContent = { type: "image", url: "a.png", alt: "a" };
  const markdown = (...children: PhrasingContent[]) => {
    const tree: Root = { type: "root", children: [{ type: "paragraph", children }] };
    const result = { tree, anchors: [], warnings: [], assets: [] };
    const producer = { name: "x", version: "1", converter: "x@1", leavesMachine: false };
    return toCanonical(result, "text/html", producer).markdown;
  };
  assert.equal(markdown(text("  one "), strong("two"), text("  ")), "one **two**\n");
  assert.equal(markdown(strong(" one"), strong("two \t")), "**one**__two__\n");
  assert.equal(markdown(text("one \n  two "), strong(" ")), "one\ntwo\n");
  assert.equal(markdown(image, text(" x "), image), "![a](a.png) x ![a](a.png)\n");
  assert.equal(markdown(text("no\u00a0")), "no\u00a0\n");
});

test("AnchorBook numbers anchors and reuses identical ones", () => {
  const book = new AnchorBook();
  assert.equal(book.add({ page: 1 }), "a1");
  assert.equal(book.add({ section: "Intro" }), "a2");
  assert.equal(book.add({ page: 1 }), "a1");
  assert.equal(book.add({ page: 1, bbox: [0, 0, 1, 1] }), "a3");
  assert.equal(book.add({ page: 1, bbox: [0, 0, 1, 1] }), "a3");
  assert.deepEqual(book.list(), [
    { id: "a1", page: 1 },
    { id: "a2", section: "Intro" },
    { id: "a3", page: 1, bbox: [0, 0, 1, 1] },
  ]);
  const node = anchorBlock(para("p"), "a1", "a1");
  anchorBlock(node, "a1", "a2");
  assert.deepEqual(node.data?.anchors, ["a1", "a2"]);
});

test("errors keep their code and details across a record", () => {
  assert.equal(errorCodes.length, 10);
  const cause = new Error("root");
  const e = new ConvertError("unavailable", "no tool", { converter: "pandoc" }, { cause });
  assert.equal(e.name, "ConvertError");
  assert.equal(e.cause, cause);
  const back = fromErrorRecord(JSON.parse(JSON.stringify(toErrorRecord(e))));
  assert.ok(back instanceof ConvertError);
  assert.deepEqual(
    [back.code, back.message, back.details],
    ["unavailable", "no tool", { converter: "pandoc" }],
  );
  assert.deepEqual(toErrorRecord(new Error("boom")), {
    code: "convert_failed",
    message: "boom",
    details: {},
  });
  assert.equal(toErrorRecord("odd").message, "odd");
  const refused = refuse("maxBytes", "too big", { mediaType: "application/pdf" });
  assert.equal(refused.code, "input_refused");
  assert.deepEqual(refused.details, { mediaType: "application/pdf", limit: "maxBytes" });
});

test("resolveLimits merges over the defaults and rejects bad values", () => {
  assert.deepEqual(resolveLimits(), defaultLimits);
  assert.deepEqual(defaultLimits, {
    maxBytes: 104857600,
    maxZipEntries: 10000,
    maxInflatedBytes: 536870912,
    maxAttachmentDepth: 3,
    maxPages: 10000,
    timeoutMs: 60000,
    maxMemoryMb: 1024,
  });
  assert.equal(resolveLimits({ maxBytes: 5, maxAttachmentDepth: 0 }).maxBytes, 5);
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => resolveLimits({ maxBytes: bad }), ConvertError);
  }
  assert.throws(() => resolveLimits({ timeoutMs: 0 }), {
    name: "ConvertError",
    code: "input_refused",
    details: { limit: "timeoutMs", reason: "invalid_limit" },
  });
  assert.throws(() => resolveLimits({ maxMemoryMb: 0 }), ConvertError);
});

test("toCanonical yields a document that satisfies the schema", () => {
  const book = new AnchorBook();
  const id = book.add({ page: 1 });
  const child = toCanonical(
    { tree: { type: "root", children: [] }, anchors: [], warnings: [], assets: [] },
    "text/plain",
    { name: "p", version: "1", converter: "c", leavesMachine: false },
  );
  assert.equal("children" in child, false);
  const result: ConverterResult = {
    tree: { type: "root", children: [anchorBlock(para("hello"), id)] },
    metadata: { title: "T", properties: { k: ["a"] } },
    anchors: book.list(),
    warnings: [{ code: "w", message: "m", anchor: id }],
    assets: [],
    children: [child],
  };
  const doc = toCanonical(result, "text/plain", {
    name: "p",
    version: "1",
    converter: "c",
    leavesMachine: false,
  });
  assert.deepEqual(validate(canonicalDocumentSchema, JSON.parse(JSON.stringify(doc))), []);
  assert.deepEqual(doc.segments, [{ start: 0, end: 5, anchors: ["a1"] }]);
  assert.equal(doc.metadata.mediaType, "text/plain");
});
