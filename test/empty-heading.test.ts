import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { chunk, convert, outline } from "../src/index.ts";
import { buildEpub } from "./support/office-fixtures.ts";

test("Markdown and HTML skip a logo without alt text for the title", async () => {
  for (const [name, input] of [
    ["readme.md", "# ![](logo.png)\n# Real Title"],
    ["index.html", '<h1><img src="logo.png"></h1><h1>Real Title</h1>'],
  ] as const) {
    const doc = await convert(strToU8(input), { name });
    assert.equal(doc.metadata.title, "Real Title", name);
  }
});

function epub(body: string) {
  const files = unzipSync(buildEpub());
  const opf = "OEBPS/content.opf";
  // The engine would insert the package title as another H1.
  const pkg = files[opf];
  assert.ok(pkg);
  files[opf] = strToU8(
    strFromU8(pkg)
      .replace("<dc:title>A short book</dc:title>", "")
      .replace("<manifest>", '<manifest><item id="logo" href="logo.png" media-type="image/png"/>'),
  );
  files["OEBPS/logo.png"] = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  files["OEBPS/ch1.xhtml"] = strToU8(
    `<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`,
  );
  return zipSync(files, { level: 0 });
}

test("EPUB and HTML close the previous heading path even without an image source", async () => {
  const body = "<h2>First</h2><p>Before</p><h2><img/></h2><p>After</p>";
  for (const [name, bytes] of [
    ["book.epub", epub(body)],
    ["index.html", strToU8(body)],
  ] as const) {
    const doc = await convert(bytes, { name });
    const after = doc.markdown.indexOf("After");
    assert.ok(after > 0);
    assert.deepEqual(chunk(doc).find((c) => c.text.includes("Before"))?.headings, ["First"]);
    assert.equal(
      doc.segments.find((s) => s.start <= after && after < s.end),
      undefined,
      name,
    );
    assert.deepEqual(chunk(doc).find((c) => c.text.includes("After"))?.headings, [], name);
    const [first, empty] = outline(doc);
    assert.deepEqual(first?.path, ["First"]);
    assert.deepEqual(empty?.path, []);
    assert.equal(first?.end, empty?.start);
  }
});

test("an unnamed heading keeps only its parent in the path of deeper headings", async () => {
  const doc = await convert(strToU8("# Guide\n## First\n## ![](logo.png)\n### Next\nBody"), {
    name: "guide.md",
  });
  assert.deepEqual(
    outline(doc).map((h) => h.path),
    [["Guide"], ["Guide", "First"], ["Guide"], ["Guide", "Next"]],
  );
  assert.deepEqual(chunk(doc).at(-1)?.headings, ["Guide", "Next"]);
});

test("an embedded EPUB image without alt text returns the path to the parent", async () => {
  const bytes = epub(
    '<h1>Guide</h1><h2>First</h2><p>Before</p><h2><img src="logo.png"/></h2><p>After</p>',
  );
  const doc = await convert(bytes, { name: "book.epub" });
  const piece = chunk(doc).find((c) => c.text.includes("After"));
  assert.deepEqual(
    piece?.anchors.map((a) => a.section),
    ["Guide"],
  );
  assert.deepEqual(piece?.headings, ["Guide"]);
  assert.match(doc.markdown, /## !\[\]\(/);
});
