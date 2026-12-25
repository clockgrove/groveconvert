import assert from "node:assert/strict";
import { test } from "node:test";
import { zipSync } from "fflate";
import { convert } from "../src/convert.ts";
import { detectMediaType } from "../src/detect.ts";
import { ConvertError } from "../src/errors.ts";
import { decodeHtml, decodeText } from "../src/text.ts";
import { buildCfb } from "./support/cfb.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const x = enc("x");

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function cfb(streamName: string, data = x): Uint8Array {
  return buildCfb([{ name: streamName, data }]);
}

async function unsupported(bytes: Uint8Array, name?: string): Promise<ConvertError> {
  try {
    await detectMediaType(bytes, name);
  } catch (e) {
    assert.ok(e instanceof ConvertError);
    assert.equal(e.code, "unsupported_media");
    return e;
  }
  throw new Error("expected unsupported_media");
}

test("zip based formats are detected from part names", async () => {
  const ct = { "[Content_Types].xml": x };
  const cases: Array<[Record<string, Uint8Array>, string]> = [
    [{ ...ct, "word/document.xml": x }, DOCX],
    [
      { ...ct, "word/document.xml": x, "word/vbaProject.bin": x },
      "application/vnd.ms-word.document.macroEnabled.12",
    ],
    [{ ...ct, "ppt/presentation.xml": x }, PPTX],
    [
      { ...ct, "ppt/presentation.xml": x, "ppt/vbaProject.bin": x },
      "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
    ],
    [{ ...ct, "xl/workbook.xml": x }, XLSX],
    [
      { ...ct, "xl/workbook.xml": x, "xl/vbaProject.bin": x },
      "application/vnd.ms-excel.sheet.macroEnabled.12",
    ],
    [{ ...ct, "xl/workbook.bin": x }, "application/vnd.ms-excel.sheet.binary.macroEnabled.12"],
  ];
  for (const [files, expected] of cases) {
    assert.equal(await detectMediaType(zipSync(files)), expected);
  }
});

test("ODF and EPUB are detected from the mimetype entry", async () => {
  for (const type of [
    "application/epub+zip",
    "application/vnd.oasis.opendocument.text",
    "application/vnd.oasis.opendocument.spreadsheet",
    "application/vnd.oasis.opendocument.presentation",
  ]) {
    const zip = zipSync({ mimetype: [enc(type), { level: 0 }], "content.xml": x });
    assert.equal(await detectMediaType(zip), type);
  }
});

test("WAV, MP3 and MP4 require byte signatures regardless of name or hint", async () => {
  const mp3 = new Uint8Array(417);
  mp3.set([0xff, 0xfb, 0x90, 0x64]);
  assert.equal(await detectMediaType(enc("RIFF\x24\0\0\0WAVEfmt "), "x.mp4"), "audio/wav");
  assert.equal(await detectMediaType(mp3, "x.wav"), "audio/mpeg");
  assert.equal(await detectMediaType(enc("\0\0\0\x10ftypisom\0\0\0\0"), "x.mp3"), "video/mp4");
  await assert.rejects(detectMediaType(enc("words"), "x.mp4", { mediaType: "audio/mpeg" }), {
    code: "unsupported_media",
  });
});

test("PDF, RTF and MSG are detected from bytes", async () => {
  assert.equal(await detectMediaType(enc("%PDF-1.7\n%%EOF\n")), "application/pdf");
  assert.equal(await detectMediaType(enc("{\\rtf1\\ansi hello}")), "application/rtf");
  assert.equal(await detectMediaType(cfb("__properties_version1.0")), "application/vnd.ms-outlook");
  assert.equal(await detectMediaType(cfb("__substg1.0_0037001F")), "application/vnd.ms-outlook");
});

test("text formats come from extension, hint or content", async () => {
  const t = enc("a,b\n1,2\n");
  assert.equal(await detectMediaType(t, "x.CSV"), "text/csv");
  assert.equal(await detectMediaType(t, "x.tsv"), "text/tab-separated-values");
  assert.equal(await detectMediaType(t, "x.md"), "text/markdown");
  assert.equal(await detectMediaType(t, "x.htm"), "text/html");
  assert.equal(await detectMediaType(t, "x.vtt"), "text/vtt");
  assert.equal(await detectMediaType(t, "x.srt"), "application/x-subrip");
  assert.equal(await detectMediaType(t, "x.eml"), "message/rfc822");
  assert.equal(
    await detectMediaType(t, "noext", { mediaType: "text/csv; charset=utf-8" }),
    "text/csv",
  );
  assert.equal(await detectMediaType(enc("WEBVTT\n\n"), "x"), "text/vtt");
  assert.equal(await detectMediaType(enc("<!DOCTYPE html><p>x"), "x"), "text/html");
  assert.equal(
    await detectMediaType(enc("From: a@b.c\nDate: today\n\nbody"), "x"),
    "message/rfc822",
  );
  assert.equal(
    await detectMediaType(enc("1\n00:00:01,000 --> 00:00:02,000\nhi\n"), "x"),
    "application/x-subrip",
  );
});

test("text of no other type is text/plain, and structured text goes by extension or hint", async () => {
  assert.equal(await detectMediaType(enc("just words"), "x.txt"), "text/plain");
  assert.equal(await detectMediaType(enc("just words")), "text/plain");
  assert.equal(await detectMediaType(enc("x = 1"), "x.py"), "text/plain");
  assert.equal(await detectMediaType(enc('{"a":1}'), "x.JSON"), "application/json");
  assert.equal(await detectMediaType(enc("a: 1"), "x.yml"), "application/yaml");
  assert.equal(await detectMediaType(enc("<a/>"), "x.xml"), "application/xml");
  assert.equal(await detectMediaType(enc('<?xml version="1.0"?><a/>')), "application/xml");
  const hint = { mediaType: "application/json; charset=utf-8" };
  assert.equal(await detectMediaType(enc("{}"), "x", hint), "application/json");
  for (const [bytes, name] of [
    [enc("oops"), "x.pdf"],
    [enc("a\x01\x02b"), "x.txt"],
    [enc(""), "x.pdf"],
    [enc("\x01"), undefined],
  ] as const) {
    const e = await unsupported(bytes, name);
    assert.equal(e.details.mediaType, "application/octet-stream");
  }
});

test("bytes beat the extension for binary, and an extension never makes a binary type", async () => {
  assert.equal(await detectMediaType(enc("%PDF-1.4\n"), "x.csv"), "application/pdf");
  const random = Uint8Array.from({ length: 64 }, (_, i) => (i * 37 + 200) % 256);
  random[3] = 0;
  const e = await unsupported(random, "x.docx");
  assert.equal(e.details.mediaType, "application/octet-stream");
  assert.match(e.message, /application\/octet-stream/);
});

test("legacy Office files are detected, and other compound files are unsupported and named", async () => {
  const legacy: Array<[string, string]> = [
    ["WordDocument", "application/msword"],
    ["Workbook", "application/vnd.ms-excel"],
    ["PowerPoint Document", "application/vnd.ms-powerpoint"],
  ];
  for (const [stream, type] of legacy) {
    assert.equal(await detectMediaType(cfb(stream), "x.docx"), type);
  }
  const cases: Array<[string, string]> = [
    ["Book", "application/vnd.ms-excel"],
    ["Other", "application/x-cfb"],
  ];
  for (const [stream, type] of cases) {
    const e = await unsupported(cfb(stream), "x.docx");
    assert.equal(e.details.mediaType, type);
    assert.ok(e.message.includes(type));
  }
});

test("a legacy type is named from the compound file's directory, not from text in a stream", async () => {
  const slideText = Buffer.from("Book Workbook WordDocument __substg1.0_0037001F", "utf16le");
  assert.equal(
    await detectMediaType(cfb("PowerPoint Document", slideText)),
    "application/vnd.ms-powerpoint",
  );
  const other = await unsupported(cfb("Other", slideText));
  assert.equal(other.details.mediaType, "application/x-cfb");
});

test("a plain zip is an archive; iWork and unknown Office packages are not", async () => {
  assert.equal(await detectMediaType(zipSync({ "a.txt": x })), "application/zip");
  for (const names of [["Index/Document.iwa"], ["[Content_Types].xml", "visio/document.xml"]]) {
    await unsupported(zipSync(Object.fromEntries(names.map((n) => [n, x]))));
  }
});

test("UTF-16 without a BOM is read, and a binary file with zero bytes is not", async () => {
  const words = "A note without a byte order mark: café, naïve.";
  const le = new Uint8Array(Buffer.from(words, "utf16le"));
  const be = new Uint8Array(Buffer.from(words, "utf16le").swap16());
  for (const bytes of [le, be]) {
    assert.equal(decodeText(bytes), words);
    assert.equal(decodeHtml(bytes), words);
    assert.equal(await detectMediaType(bytes, "note.txt"), "text/plain");
  }
  const numbers = Uint8Array.from({ length: 512 }, (_, i) => (i % 2 ? 0 : (i / 2) % 200));
  await unsupported(numbers);
});

test("a blank file is an empty document", async () => {
  for (const [bytes, name] of [
    [enc(""), "empty.txt"],
    [enc(""), undefined],
    [enc(" \n\n"), "dependency_links.txt"],
    [enc(""), "run.sh"],
    [enc(""), "empty.csv"],
    [enc(""), "empty.md"],
    [enc(""), "empty.html"],
    [enc(""), "empty.json"],
  ] as const) {
    const doc = await convert(bytes, name ? { name } : {});
    assert.equal(doc.markdown.trim(), "", name);
    assert.deepEqual(doc.segments, [], name);
  }
});

test("a stray control character does not make a text binary, and many do", async () => {
  const page = "An ordinary line of text.\n".repeat(100);
  assert.equal(await detectMediaType(enc(`${page}\x02${page}`), "a.txt.bak"), "text/plain");
  assert.equal(await detectMediaType(enc("a bell \x07 rang"), "bell.log"), "text/plain");
  const progress = "10%\b\b\b20%, then on to the next of the files that are left to read\n".repeat(
    9,
  );
  assert.equal(await detectMediaType(enc(progress)), "text/plain");
  await unsupported(enc("\x01\x02\x03 ab ".repeat(40)));
});

test("decodeText honours BOM, hint, UTF-8, then the detected legacy encoding", () => {
  assert.equal(decodeText(Uint8Array.of(0xef, 0xbb, 0xbf, 0x68, 0x69)), "hi");
  assert.equal(decodeText(Uint8Array.of(0xff, 0xfe, 0x68, 0x00)), "h");
  assert.equal(decodeText(Uint8Array.of(0xfe, 0xff, 0x00, 0x68)), "h");
  assert.equal(decodeText(Uint8Array.of(0xe9), "latin1"), "é");
  assert.equal(decodeText(enc("é")), "é");
  const cp1252 = "Café prices rose to 5 € at the église in Zürich.";
  const bytes = Uint8Array.from(cp1252, (c) => (c === "€" ? 0x80 : c.charCodeAt(0)));
  assert.equal(decodeText(bytes), cp1252);
});

const bytesOf = (...parts: Array<number[] | string>) =>
  Uint8Array.from(
    parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)),
  );

test("raster images are detected from magic bytes", async () => {
  const zeros = (n: number) => new Array<number>(n).fill(0);
  const cases: Array<[Uint8Array, string]> = [
    [
      bytesOf(
        [0x89],
        "PNG\r\n",
        [0x1a, 0x0a, 0, 0, 0, 13],
        "IHDR",
        [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0],
      ),
      "image/png",
    ],
    [bytesOf([0xff, 0xd8, 0xff, 0xe0, 0, 16], "JFIF", zeros(20)), "image/jpeg"],
    [bytesOf("GIF89a", [1, 0, 1, 0, 0, 0, 0], ";"), "image/gif"],
    [bytesOf("BM", [58, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0], zeros(40)), "image/bmp"],
    [bytesOf("II*", [0, 8, 0, 0, 0], zeros(30)), "image/tiff"],
    [bytesOf("RIFF", [26, 0, 0, 0], "WEBPVP8 ", zeros(20)), "image/webp"],
    [bytesOf([0, 0, 0, 0x18], "ftypheic", [0, 0, 0, 0], "mif1heic", zeros(40)), "image/heic"],
    [bytesOf([0, 0, 0, 0x18], "ftypheix", [0, 0, 0, 0], "mif1heic", zeros(40)), "image/heic"],
    [bytesOf([0, 0, 0, 0x18], "ftypmif1", [0, 0, 0, 0], "heic", zeros(44)), "image/heif"],
    [bytesOf([0, 0, 0, 0x18], "ftypavif", [0, 0, 0, 0], "mif1miaf", zeros(40)), "image/avif"],
    [bytesOf([0, 0, 0, 0x18], "ftypavis", [0, 0, 0, 0], "mif1miaf", zeros(40)), "image/avif"],
  ];
  for (const [bytes, expected] of cases) {
    assert.equal(await detectMediaType(bytes), expected);
    assert.equal(await detectMediaType(bytes, "x.txt"), expected);
  }
});

test("SVG is detected from content, XML prolog and extension", async () => {
  const svg = "image/svg+xml";
  assert.equal(await detectMediaType(enc('<svg xmlns="http://www.w3.org/2000/svg"/>')), svg);
  assert.equal(
    await detectMediaType(
      enc('\uFEFF\n<?xml version="1.0"?>\n<!-- c -->\n<!DOCTYPE svg PUBLIC "a" "b">\n<svg/>'),
    ),
    svg,
  );
  assert.equal(await detectMediaType(enc("<g/>"), "x.SVG"), svg);
  assert.equal(await detectMediaType(enc("<g/>"), "x", { mediaType: svg }), svg);
  assert.equal(await detectMediaType(enc("<g/>"), "x.xml"), "application/xml");
  const subset = '<!DOCTYPE svg [ <!ATTLIST svg a CDATA "x"> ] >\n<svg/>';
  assert.equal(await detectMediaType(enc(subset)), svg);
});

test("an unterminated doctype with many spaces is read in linear time", async () => {
  const head = `<!doctype${" ".repeat(60000)}`;
  const started = performance.now();
  const type = await detectMediaType(enc(head), "x.md");
  assert.ok(performance.now() - started < 10_000, `took ${performance.now() - started} ms`);
  assert.equal(type, "text/markdown");
});

test("an image type that is not listed is unsupported", async () => {
  const ico = bytesOf(
    [0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 32, 0, 40, 0, 0, 0, 22, 0, 0, 0],
    [0, 0, 0, 0],
  );
  const e = await unsupported(ico, "x.png");
  assert.match(String(e.details.mediaType), /^image\//);
});
