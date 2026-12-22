import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { convert, markdownToText } from "../../src/index.ts";

const url = "https://tide.example/2026/bridge.html";
const page = (name: string) =>
  readFileSync(new URL(`../fixtures/html/page-${name}.html`, import.meta.url));
const article = (bytes: Uint8Array, hints = { url }) =>
  convert(bytes, { name: "page.html", converter: "article", hints });

test("a news page is its story, with its author, date and site", async () => {
  const doc = await article(page("news"));
  assert.deepEqual(doc.metadata, {
    mediaType: "text/html",
    title: "Harbour bridge reopens after repairs",
    authors: ["Mina Okafor"],
    created: "2026-03-04T09:30:00Z",
    language: "en",
    properties: { site: "The Daily Tide" },
  });
  assert.match(doc.markdown, /^# Harbour bridge reopens after repairs\n/);
  assert.match(doc.markdown, /\n## What happens next\n[\s\S]*\n- Lorries: from June/);
  assert.match(
    doc.markdown,
    /!\[Cars cross the bridge\]\(https:\/\/tide\.example\/img\/bridge\.jpg\)/,
  );
  assert.match(doc.markdown, /\[full report\]\(https:\/\/tide\.example\/reports\/bridge\.pdf\)/);
  assert.doesNotMatch(doc.markdown, /Weather|Most read|one oar|Terms|newsletter/);
  assert.deepEqual(doc.warnings, []);
  assert.match(doc.producer.converter, /^article@/);
});

test("documentation keeps its table, code and places to link to", async () => {
  const doc = await article(page("documentation"));
  assert.match(doc.markdown, /^# Retries\n/);
  assert.match(doc.markdown, /\| `attempts` \| 3 \|/);
  assert.match(doc.markdown, /```js\nconst client = connect\(\{\n {2}attempts: 5,/);
  assert.match(doc.markdown, /\(https:\/\/tide\.example\/docs\/v2\/errors#codes\)/);
  assert.match(doc.markdown, /\[the settings\]\(#settings\)/);
  assert.doesNotMatch(doc.markdown, /Install|Privacy/);
  const fragments = doc.anchors.flatMap((a) => ("fragment" in a ? [a.fragment] : []));
  assert.deepEqual(fragments, ["settings", "example"]);
});

test("a forum thread keeps every post", async () => {
  const text = markdownToText((await article(page("forum"))).markdown);
  for (const part of ["comes out flat", "proved for too long", "used less water", "stood up"]) {
    assert.ok(text.includes(part), part);
  }
  assert.doesNotMatch(text, /Report|Culture/);
});

test("a page with no article converts whole and says so", async () => {
  const doc = await article(page("links"));
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["no_article"],
  );
  assert.match(doc.markdown, /\[Weather\]\(https:\/\/tide\.example\/weather\)/);
  assert.match(doc.markdown, /Choir seeks singers/);
  for (const html of ["<p>", "<!doctype html><title>x</title>", "<p>Too short.</p>"]) {
    const { warnings } = await article(Buffer.from(html));
    assert.ok(
      warnings.some((w) => w.code === "no_article"),
      html,
    );
  }
});

test("a page converts whole unless the article is asked for", async () => {
  const doc = await convert(page("news"));
  assert.match(doc.producer.converter, /^html@/);
  assert.match(doc.markdown, /Weather/);
  assert.match(doc.markdown, /\[full report\]\(\/reports\/bridge\.pdf\)/);
});

test("the page's address completes its links, from its base when it has one", async () => {
  const html =
    '<base href="/d/"><a href="x?a=1&b">1</a> <a href="#n">2</a> <a href="mailto:a@b.c">3</a> <img src="//i.example/p.png" alt=4> <a href="http://[">5</a>';
  const { markdown } = await convert(Buffer.from(html), { hints: { mediaType: "text/html", url } });
  assert.ok(markdown.includes("[1](https://tide.example/d/x?a=1\\&b)"), markdown);
  assert.ok(markdown.includes("[2](#n)"));
  assert.ok(markdown.includes("[3](mailto:a@b.c)"));
  assert.ok(markdown.includes("![4](https://i.example/p.png)"));
  assert.ok(markdown.includes("[5](http://\\[)"));
});

test("scripts, hidden text and odd markup in an article do no harm", async () => {
  const story =
    "The council met on Monday, and voted, after a long debate, to keep the ferry. ".repeat(8);
  const html = `<html><body><article><h1>Ferry "stays" & sails</h1><p onclick='x("a>b")' data-a='"' a=b=c>${story}</p>
    <p style="display:none">secret words</p><script>alert("</p>")</script><p>${story}<a href="javascript:x()">go</a> 1 < 2 &lt;b&gt;</p></article></body></html>`;
  const { markdown } = await article(Buffer.from(html));
  assert.doesNotMatch(markdown, /secret|alert|javascript/);
  assert.ok(markdownToText(markdown).endsWith("go 1 < 2 <b>"));
});
