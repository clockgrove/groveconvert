import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { convert } from "../src/index.ts";
import type { CanonicalDocument } from "../src/index.ts";

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG = new Uint8Array(Buffer.from(PNG_BASE64, "base64"));
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_R = REL;
const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const NS_WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const NS_PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

const rels = (...items: string[]) =>
  `${XML}<Relationships xmlns="${PKG_REL}">${items.join("")}</Relationships>`;
const rel = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
const types = (...overrides: string[]) =>
  `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${overrides.join("")}</Types>`;

function zip(parts: Record<string, string | Uint8Array>, storedFirst: string): Uint8Array {
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  const first = parts[storedFirst];
  files[storedFirst] = [
    typeof first === "string" ? strToU8(first) : (first as Uint8Array),
    { level: 0 },
  ];
  for (const [name, data] of Object.entries(parts)) {
    if (name !== storedFirst) files[name] = typeof data === "string" ? strToU8(data) : data;
  }
  return zipSync(files, { mtime: new Date(Date.UTC(2024, 0, 1)) });
}

function docx(image: Uint8Array = PNG): Uint8Array {
  const drawing = `<w:drawing><wp:inline><wp:docPr id="1" name="Picture 1" descr="A dot"/><a:graphic><a:graphicData uri="${NS_PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="dot.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
  return zip(
    {
      "[Content_Types].xml": types(
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
      ),
      "_rels/.rels": rels(rel("rId1", `${REL}/officeDocument`, "word/document.xml")),
      "word/document.xml": `${XML}<w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}" xmlns:wp="${NS_WP}" xmlns:a="${NS_A}" xmlns:pic="${NS_PIC}"><w:body><w:p><w:r><w:t>Before</w:t></w:r></w:p><w:p><w:r>${drawing}</w:r></w:p><w:sectPr/></w:body></w:document>`,
      "word/_rels/document.xml.rels": rels(rel("rIdImg", `${REL}/image`, "media/dot.png")),
      "word/media/dot.png": image,
    },
    "[Content_Types].xml",
  );
}

function pptx(): Uint8Array {
  const pic = `<p:pic><p:nvPicPr><p:cNvPr id="4" name="Picture 3" descr="A dot"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill><p:spPr/></p:pic>`;
  const title = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>Welcome</a:t></a:r></a:p></p:txBody></p:sp>`;
  return zip(
    {
      "[Content_Types].xml": types(
        '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
        '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>',
      ),
      "_rels/.rels": rels(rel("rId1", `${REL}/officeDocument`, "ppt/presentation.xml")),
      "ppt/presentation.xml": `${XML}<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:sldIdLst><p:sldId id="256" r:id="rId11"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": rels(rel("rId11", `${REL}/slide`, "slides/slide1.xml")),
      "ppt/slides/slide1.xml": `${XML}<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${title}${pic}</p:spTree></p:cSld></p:sld>`,
      "ppt/slides/_rels/slide1.xml.rels": rels(rel("rIdImg", `${REL}/image`, "../media/dot.png")),
      "ppt/media/dot.png": PNG,
    },
    "[Content_Types].xml",
  );
}

function epub(): Uint8Array {
  return zip(
    {
      mimetype: "application/epub+zip",
      "META-INF/container.xml": `${XML}<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      "OEBPS/content.opf": `${XML}<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:0000</dc:identifier><dc:title>A short book</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="img" href="dot.png" media-type="image/png"/></manifest><spine><itemref idref="c1"/></spine></package>`,
      "OEBPS/ch1.xhtml": `${XML}<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter one</h1><p>It began quietly.</p><p><img src="dot.png" alt="A dot"/></p></body></html>`,
      "OEBPS/dot.png": PNG,
    },
    "mimetype",
  );
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

function eml(subject: string, ...parts: string[]): string {
  const bnd = `bnd-${subject}`;
  return [
    "From: Ada <ada@example.com>",
    "To: Grace <grace@example.com>",
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${bnd}"`,
    "",
    `--${bnd}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    `${subject} body.`,
    ...parts.flatMap((p) => [`--${bnd}`, p]),
    `--${bnd}--`,
    "",
  ].join("\r\n");
}

const attachment = (name: string, bytes: Uint8Array) =>
  [
    `Content-Type: image/png; name="${name}"`,
    "Content-Transfer-Encoding: base64",
    `Content-Disposition: attachment; filename="${name}"`,
    "",
    b64(bytes),
  ].join("\r\n");

const rfc822 = (name: string, inner: string) =>
  [
    "Content-Type: message/rfc822",
    `Content-Disposition: attachment; filename="${name}"`,
    "",
    inner,
  ].join("\r\n");

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function* walk(doc: CanonicalDocument): Generator<CanonicalDocument> {
  yield doc;
  for (const child of doc.children ?? []) yield* walk(child);
}

function checkStore(doc: CanonicalDocument, store: Map<string, Uint8Array>): number {
  let checked = 0;
  for (const d of walk(doc)) {
    for (const asset of d.assets) {
      if (!asset.sha256) continue;
      const bytes = store.get(asset.sha256);
      assert.ok(bytes, `bytes of ${asset.name}`);
      assert.equal(sha(bytes), asset.sha256);
      assert.equal(bytes.byteLength, asset.byteLength);
      checked++;
    }
  }
  return checked;
}

const overLimit = (doc: CanonicalDocument) =>
  [...walk(doc)].flatMap((d) => d.warnings.filter((w) => w.code === "asset_over_limit"));

const cases: Array<[string, string, () => Uint8Array | Promise<Uint8Array>, string]> = [
  ["a DOCX", "dot.docx", () => docx(), "image/png"],
  ["a PPTX", "dot.pptx", () => pptx(), "image/png"],
  ["an EPUB", "dot.epub", () => epub(), "image/png"],
];

for (const [label, name, build, mediaType] of cases) {
  test(`an image in ${label} comes back as bytes matching its listing`, async () => {
    const { document, assets } = await convert(await build(), { name, assets: true });
    const listed = document.assets.filter((a) => a.mediaType === mediaType);
    assert.equal(listed.length, 1);
    const [image] = listed;
    assert.ok(image?.sha256);
    assert.deepEqual(assets.get(image.sha256), PNG);
    assert.equal(image.byteLength, PNG.byteLength);
    assert.equal(checkStore(document, assets), document.assets.length);
    assert.deepEqual(overLimit(document), []);
  });
}

test("an email attachment comes back as bytes matching its listing, children included", async () => {
  const bytes = new Uint8Array(
    await readFile(new URL("./fixtures/email/note.eml", import.meta.url)),
  );
  const { document, assets } = await convert(bytes, { name: "note.eml", assets: true });
  assert.deepEqual(
    document.assets.map((a) => a.name),
    ["regions.csv", "forward.eml"],
  );
  assert.equal(checkStore(document, assets), 3);
  const csv = document.assets[0];
  assert.ok(csv?.sha256);
  assert.match(
    Buffer.from(assets.get(csv.sha256) as Uint8Array).toString("utf8"),
    /^Region,Revenue/,
  );

  const png = new Uint8Array(
    await convert(strToU8(eml("PNG", attachment("dot.png", PNG))), {
      name: "png.eml",
      assets: true,
    }).then((r) => {
      const listed = r.document.assets.find((a) => a.name === "dot.png");
      assert.ok(listed?.sha256);
      assert.equal(
        checkStore(r.document, r.assets),
        [...walk(r.document)].reduce((n, d) => n + d.assets.length, 0),
      );
      return r.assets.get(listed.sha256) as Uint8Array;
    }),
  );
  assert.deepEqual(png, PNG);
});

test("assets of converted child documents share the returned map", async () => {
  const inner = eml("Inner", attachment("inner.png", new Uint8Array([1, 2, 3, 4])));
  const outer = eml("Outer", rfc822("inner.eml", inner));
  const { document, assets } = await convert(strToU8(outer), { name: "outer.eml", assets: true });
  const child = document.children?.[0];
  assert.deepEqual(
    child?.assets.map((a) => a.name),
    ["inner.png"],
  );
  assert.equal(checkStore(document, assets), 2);
});

test("without assets: true the result is a bare document and the listing is unchanged", async () => {
  const input = docx();
  const bare = await convert(input, { name: "dot.docx" });
  assert.equal(typeof bare.markdown, "string");
  assert.equal("document" in bare, false);
  assert.equal("assets" in bare && bare.assets instanceof Map, false);
  assert.deepEqual(overLimit(bare), []);
  const withBytes = await convert(input, { name: "dot.docx", assets: true });
  assert.ok(bare.assets.length > 0);
  assert.deepEqual(bare.assets, withBytes.document.assets);
});

test("an asset that would pass maxInflatedBytes is left out but stays listed", async () => {
  const inner = eml(
    "Inner",
    attachment("c.png", new Uint8Array(Array.from({ length: 64 }, (_, i) => i))),
  );
  const small = new Uint8Array([9, 8, 7]);
  const outer = strToU8(eml("Outer", attachment("a.png", small), rfc822("inner.eml", inner)));
  const full = await convert(outer, { name: "outer.eml", assets: true });
  const attachments = full.document.assets.reduce((n, a) => n + (a.byteLength ?? 0), 0);
  assert.equal(full.assets.size, 3);
  assert.deepEqual(overLimit(full.document), []);

  const limited = await convert(outer, {
    name: "outer.eml",
    assets: true,
    limits: { maxInflatedBytes: attachments },
  });
  assert.equal(limited.assets.size, 2);
  const warnings = overLimit(limited.document);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]?.message ?? "", /maxInflatedBytes/);
  assert.deepEqual(limited.document.assets, full.document.assets);
  const missing = limited.document.assets.filter((a) => a.sha256 && !limited.assets.has(a.sha256));
  assert.equal(missing.length, 1);
  assert.equal(warnings[0]?.asset, missing[0]?.id);
  assert.ok(limited.document.markdown.length > 0);
});

test("an asset larger than maxBytes is left out when the container compresses it", async () => {
  const big = new Uint8Array(200_000);
  const input = docx(big);
  assert.ok(input.byteLength < 20_000);
  const { document, assets } = await convert(input, {
    name: "big.docx",
    assets: true,
    limits: { maxBytes: 50_000 },
  });
  const listed = document.assets.find((a) => a.byteLength === big.byteLength);
  assert.ok(listed?.sha256);
  assert.equal(assets.has(listed.sha256), false);
  const warnings = overLimit(document);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]?.message ?? "", /maxBytes/);
});
