import assert from "node:assert/strict";
import { test } from "node:test";
import type { Nodes, Root } from "mdast";
import { markdownConverter } from "../src/converters/markdown.ts";
import { defaultLimits } from "../src/limits.ts";
import { parseMarkdown } from "../src/plain.ts";
import { toCanonical } from "../src/serialize.ts";

type Found = { type: string; value: string; meta?: string | null };

const maths = (node: Nodes): Found[] => {
  const found: Found[] = [];
  const visit = (n: Nodes): void => {
    if (n.type === "math") found.push({ type: n.type, value: n.value, meta: n.meta });
    else if (n.type === "inlineMath") found.push({ type: n.type, value: n.value });
    if ("children" in n) for (const child of n.children) visit(child);
  };
  visit(node);
  return found;
};
const read = (markdown: string): Root => parseMarkdown(markdown);
const paragraphText = (tree: Root): string[] =>
  tree.children.flatMap((c) =>
    c.type === "paragraph"
      ? c.children.map((x) => (x.type === "text" ? x.value : `<${x.type}>`))
      : [`[${c.type}]`],
  );

test("inline $x^2$ is inline math", () => {
  const tree = read("$x^2$");
  assert.deepEqual(maths(tree), [{ type: "inlineMath", value: "x^2" }]);
  assert.deepEqual(paragraphText(tree), ["<inlineMath>"]);
});

test("double dollars inside a paragraph are inline math", () => {
  const tree = read("a $$a$$ b");
  assert.deepEqual(maths(tree), [{ type: "inlineMath", value: "a" }]);
  assert.deepEqual(paragraphText(tree), ["a ", "<inlineMath>", " b"]);
});

test("a $$ fence is a flow block", () => {
  const tree = read("$$\na + b = c\n$$");
  assert.deepEqual(maths(tree), [{ type: "math", value: "a + b = c", meta: null }]);
  assert.deepEqual(paragraphText(tree), ["[math]"]);
});

test("a $$ fence keeps its meta", () => {
  assert.deepEqual(maths(read("$$ eq\nE = mc^2\n$$")), [
    { type: "math", value: "E = mc^2", meta: "eq" },
  ]);
});

test("an unclosed $$ block runs to the end", () => {
  assert.deepEqual(maths(read("$$\nx + y\nmore")), [
    { type: "math", value: "x + y\nmore", meta: null },
  ]);
});

test("escaped dollars stay text", () => {
  const tree = read("\\$5 and \\$6");
  assert.deepEqual(maths(tree), []);
  assert.deepEqual(paragraphText(tree), ["$5 and $6"]);
});

test("a single dollar with spaces around the content is inline math, trimmed", () => {
  assert.deepEqual(maths(read("$ a $")), [{ type: "inlineMath", value: "a" }]);
});

test("math inside a list item", () => {
  assert.deepEqual(maths(read("- item $x$\n- $$\n  y\n  $$")), [
    { type: "inlineMath", value: "x" },
    { type: "math", value: "y", meta: null },
  ]);
});

test("math inside a blockquote", () => {
  assert.deepEqual(maths(read("> q $x$\n>\n> $$\n> z\n> $$")), [
    { type: "inlineMath", value: "x" },
    { type: "math", value: "z", meta: null },
  ]);
});

test("the markdown converter writes inline and block math back as it does today", async () => {
  const text = "# T\n\nInline $x^2$ here and $$a$$.\n\n$$ eq\na + b = c\n$$\n";
  const result = await markdownConverter.convert({
    bytes: new TextEncoder().encode(text),
    mediaType: "text/markdown",
    hints: {},
    limits: defaultLimits,
    depth: 0,
  });
  const doc = toCanonical(result, "text/markdown", {
    name: "@clockgrove/groveconvert",
    version: "0.0.0",
    converter: "markdown",
    leavesMachine: false,
  });
  assert.equal(doc.markdown, "# T\n\nInline $x^2$ here and $a$.\n\n$$eq\na + b = c\n$$\n");
});
