import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { type CanonicalDocument, chunk, convert, outline } from "../src/index.ts";
import { buildDocx, buildEpub, buildOdt } from "./support/office-fixtures.ts";

test("Markdown and HTML skip a logo without alt text for the title", async () => {
  for (const [name, input] of [
    ["readme.md", "# ![](logo.png)\n# Real Title"],
    ["index.html", '<h1><img src="logo.png"></h1><h1>Real Title</h1>'],
  ] as const) {
    const doc = await convert(strToU8(input), { name });
    assert.equal(doc.metadata.title, "Real Title", name);
  }
});

function epub(body: string, encoding?: string) {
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
  const declaration = encoding ? `<?xml version="1.0" encoding="${encoding}"?>` : "";
  files["OEBPS/ch1.xhtml"] = strToU8(
    `${declaration}<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`,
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

function sectionAt(doc: CanonicalDocument, text: string) {
  const offset = doc.markdown.indexOf(text);
  assert.ok(offset >= 0, doc.markdown);
  const segment = doc.segments.find((s) => s.start <= offset && offset < s.end);
  return doc.anchors.find((a) => a.id === segment?.anchors[0])?.section;
}

test("EPUB image headings respect the declared chapter encoding", async () => {
  for (const encoding of ["us-ascii", "iso-8859-1", "windows-1252"]) {
    const text = "After";
    const bytes = epub(`<h1><img src="logo.png" alt="One"/></h1><p>${text}</p>`, encoding);
    const doc = await convert(bytes, { name: "book.epub" });
    assert.equal(outline(doc)[0]?.title, "One", encoding);
    assert.equal(sectionAt(doc, text), "One", encoding);
  }
});

test("deep office anchors retain parents beyond Markdown depth", async () => {
  const odt = unzipSync(buildOdt());
  const docx = unzipSync(buildDocx());
  const levels = [5, 6, 7];
  const content = odt["content.xml"];
  const document = docx["word/document.xml"];
  assert.ok(content && document);
  odt["content.xml"] = strToU8(
    strFromU8(content).replace(
      /<office:text>.*?<\/office:text>/s,
      `<office:text>${levels.map((n) => `<text:h text:outline-level="${n}">H${n}</text:h>`).join("")}<text:p>After</text:p></office:text>`,
    ),
  );
  const styles = docx["word/styles.xml"];
  assert.ok(styles);
  docx["word/styles.xml"] = strToU8(
    strFromU8(styles).replace(
      "</w:styles>",
      levels
        .map(
          (n) =>
            `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:pPr><w:outlineLvl w:val="${n - 1}"/></w:pPr></w:style>`,
        )
        .join("") + "</w:styles>",
    ),
  );
  docx["word/document.xml"] = strToU8(
    strFromU8(document).replace(
      /<w:body>.*?<\/w:body>/s,
      `<w:body>${levels.map((n) => `<w:p><w:pPr><w:pStyle w:val="Heading${n}"/></w:pPr><w:r><w:t>H${n}</w:t></w:r></w:p>`).join("")}<w:p><w:r><w:t>After</w:t></w:r></w:p></w:body>`,
    ),
  );
  for (const [name, files] of [
    ["notes.odt", odt],
    ["report.docx", docx],
  ] as const) {
    const doc = await convert(zipSync(files), { name });
    assert.equal(sectionAt(doc, "After"), "H5 > H6 > H7", name);
    assert.match(doc.markdown, /^###### H7$/m);
  }
});
