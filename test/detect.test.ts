import assert from "node:assert/strict";
import { test } from "node:test";
import { zipSync } from "fflate";
import { detectMediaType } from "../src/detect.ts";
import { ConvertError } from "../src/errors.ts";
import { decodeText } from "../src/text.ts";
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

test("plain text with no text format is unsupported text/plain", async () => {
  const e = await unsupported(enc("just words"), "x.txt");
  assert.equal(e.details.mediaType, "text/plain");
});

test("bytes beat the extension for binary, and an extension never makes a binary type", async () => {
  assert.equal(await detectMediaType(enc("%PDF-1.4\n"), "x.csv"), "application/pdf");
  const random = Uint8Array.from({ length: 64 }, (_, i) => (i * 37 + 200) % 256);
  random[3] = 0;
  const e = await unsupported(random, "x.docx");
  assert.equal(e.details.mediaType, "application/octet-stream");
  assert.match(e.message, /application\/octet-stream/);
});

test("legacy Office files are unsupported and named", async () => {
  const cases: Array<[string, string]> = [
    ["WordDocument", "application/msword"],
    ["Workbook", "application/vnd.ms-excel"],
    ["Book", "application/vnd.ms-excel"],
    ["PowerPoint Document", "application/vnd.ms-powerpoint"],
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
  const e = await unsupported(cfb("PowerPoint Document", slideText));
  assert.equal(e.details.mediaType, "application/vnd.ms-powerpoint");
  const other = await unsupported(cfb("Other", slideText));
  assert.equal(other.details.mediaType, "application/x-cfb");
});

test("an unrecognised zip is unsupported", async () => {
  const e = await unsupported(zipSync({ "a.txt": x }));
  assert.equal(e.details.mediaType, "application/zip");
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
