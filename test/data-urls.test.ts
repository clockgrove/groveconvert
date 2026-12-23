import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { type ConvertAssetsOptions, chunk, convert } from "../src/index.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const picture = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`;
const sha256 = createHash("sha256").update(PNG).digest("hex");
const run = (text: string, options: ConvertAssetsOptions) =>
  convert(new TextEncoder().encode(text), options);

const page = `<h1>Sales</h1><p>Up.</p><img alt="By month" src="${picture}">`;
const inputs = {
  "a.md": `# Sales\n\nUp.\n\n![By month](${picture})\n\n![Again][x]\n\n<img alt="Tag" src="${picture}">\n\n[x]: ${picture}\n`,
  "a.html": page,
  "a.eml": `From: a@example.com\r\nSubject: Sales\r\nMIME-Version: 1.0\r\nContent-Type: text/html\r\n\r\n${page}\r\n`,
};

for (const [name, text] of Object.entries(inputs)) {
  test(`${name}: an embedded picture becomes one asset that the Markdown names`, async () => {
    const { document, assets } = await run(text, { name, assets: true });
    assert.match(document.markdown, /!\[By month\]\(image1\.png\)/);
    assert.doesNotMatch(document.markdown, /data:|base64/);
    assert.equal(document.assets.length, 1);
    const [asset] = document.assets;
    assert.deepEqual(
      [asset?.name, asset?.mediaType, asset?.byteLength, asset?.sha256],
      ["image1.png", "image/png", PNG.byteLength, sha256],
    );
    assert.ok(document.anchors.some((a) => a.id === asset?.anchor));
    assert.deepEqual(new Uint8Array(assets.get(sha256) ?? []), new Uint8Array(PNG));
  });
}

test("a percent-encoded SVG and a file that is not a picture become assets", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  const { document, assets } = await run(
    `![Logo](data:image/svg+xml,${encodeURIComponent(svg)}) [Notes](data:text/csv;base64,YSxi)`,
    { name: "a.md", assets: true },
  );
  assert.equal(document.markdown, "![Logo](image1.svg) [Notes](file2.csv)\n");
  assert.deepEqual(
    document.assets.map((a) => Buffer.from(assets.get(a.sha256 ?? "") ?? []).toString()),
    [svg, "a,b"],
  );
});

test("a large embedded picture adds nothing to the chunks", async () => {
  const data = Buffer.alloc(1_500_000, 7).toString("base64");
  const text = `# Sales\n\nUp.\n\n![By month](data:image/png;base64,${data})\n`;
  const doc = await convert(new TextEncoder().encode(text), { name: "a.md" });
  assert.equal((await chunk(doc)).length, 1);
});

const text = async (markdown: string) => {
  const { document, assets } = await run(markdown, { name: "a.md", assets: true });
  return {
    document,
    bytes: document.assets.map((a) => Buffer.from(assets.get(a.sha256 ?? "") ?? [])),
  };
};

test("a reference-style picture is anchored where it is shown", async () => {
  const { document } = await text(`# One\n\n![][a]\n\n# Two\n\nText.\n\n[a]: <${picture}>\n`);
  const anchor = document.anchors.find((a) => a.id === document.assets[0]?.anchor);
  assert.equal(anchor?.section, "One");
});

test("percent-encoded data is decoded byte by byte", async () => {
  const { bytes } = await text(
    "![a](data:image/gif,GIF89a%01%00%FF) ![b](data:image/svg+xml,%3Csvg%20width='100%'/%3E)",
  );
  assert.deepEqual(bytes, [
    Buffer.from("GIF89a\x01\x00\xff", "latin1"),
    Buffer.from("<svg width='100%'/>"),
  ]);
});

test("asset names avoid the document's own addresses and carry usual extensions", async () => {
  const { document } = await text(
    [
      `![local](image1.png) ![embedded](${picture})`,
      "[t](data:text/plain,hi) [i](data:image/x-icon,hi)",
      "[x](data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,hi)",
      "[o](data:application/vnd.other.thing,hi) <data:text/csv,a>",
    ].join("\n\n"),
  );
  assert.deepEqual(
    document.assets.map((a) => a.name),
    ["image2.png", "file3.txt", "image4.ico", "file5.xlsx", "file6.bin", "file7.csv"],
  );
  assert.match(document.markdown, /!\[local\]\(image1\.png\) !\[embedded\]\(image2\.png\)/);
  assert.doesNotMatch(document.markdown, /data:/);
});
