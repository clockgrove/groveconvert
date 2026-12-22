import assert from "node:assert/strict";
import { test } from "node:test";
import { chunk, convert, htmlToText, markdownToText } from "../src/index.ts";

test("Markdown becomes the text a reader sees", () => {
  const cases: [string, string][] = [
    ["R\\&D uses \\_\\_main\\_\\_", "R&D uses __main__"],
    ["1\\. Definitions", "1. Definitions"],
    ["## A *b* **c** `d` ~~e~~", "A b c d e"],
    ["[site](https://a.example/x) and ![a cat](cat.png)", "site and a cat"],
    ["one\ntwo\\\nthree", "one two\nthree"],
    ["one\n\ntwo", "one\n\ntwo"],
    ["- a\n- b\n  - c\n\n<!---->\n\n- d", "a\nb\nc\n\nd"],
    ["- [x] done", "done"],
    ["> quoted\n>\n> twice", "quoted\n\ntwice"],
    ["```js\nconst a = 1;\n  b();\n```", "const a = 1;\n  b();"],
    ["$x^2$ is a square", "x^2 is a square"],
    ["| a | b |\n|-|-|\n| c \\| d | |\n| | *e* |", "a\tb\nc | d\n\te"],
    ["Said[^1].\n\n[^1]: By her.", "Said.\n\nBy her."],
    ["", ""],
  ];
  for (const [markdown, text] of cases) assert.equal(markdownToText(markdown), text, markdown);
});

test("rows cut from a table are read as rows", () => {
  assert.equal(markdownToText("| 1 | R\\&D |\n| 2 | x \\| y | z |"), "1\tR&D\n2\tx | y\tz");
  assert.equal(markdownToText("| only |"), "only");
  assert.equal(markdownToText("|a| is a set"), "|a| is a set");
});

test("every chunk and segment of a document has its text", async () => {
  const rows = Array.from({ length: 200 }, (_, i) => `${i},item_${i}*`);
  const doc = await convert(Buffer.from(["id,name", ...rows].join("\n")), { name: "a.csv" });
  const text = chunk(doc, { maxChars: 300 }).map((c) => markdownToText(c.text));
  assert.ok(text.length > 5);
  assert.deepEqual(text.join("\n").split("\n"), [
    "id\tname",
    ...rows.map((r) => r.replace(",", "\t")),
  ]);
});

test("HTML becomes the text a browser shows", () => {
  const cases: [string, string][] = [
    [
      "<p>One <b>two</b></p><script>evil()</script><style>p{}</style>three<br>four",
      "One two\n\nthree\nfour",
    ],
    ["x &lt; y &amp;&amp; z &gt; w &#39;q&#x27; &eacute;", "x < y && z > w 'q' é"],
    ["if a < b then c > d", "if a < b then c > d"],
    ["<ul><li>a<li>b</ul><p>c", "a\nb\n\nc"],
    ["<table><tr><th>k<th>v<tr><td>1<td>2</table>", "k\tv\n1\t2"],
    ['<a href="javascript:x()">go</a> <span hidden>no</span><p style="display:none">no</p>', "go"],
    ["<div><p>open <i>and <b>never</i> closed", "open and never closed"],
    ["*not* _marks_ 1. R&amp;D", "*not* _marks_ 1. R&D"],
    ["<", "<"],
    ["", ""],
  ];
  for (const [html, text] of cases) assert.equal(htmlToText(html), text, html);
});

test("HTML nested too deep for a tree still gives its text", () => {
  const deep = `${"<div>".repeat(200_000)}a &amp; b<script>no()</script>`;
  assert.equal(htmlToText(deep), "a & b");
});
