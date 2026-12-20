import { fileTypeFromBuffer } from "file-type";
import type { Hints } from "./converter.ts";
import { ConvertError } from "./errors.ts";
import { decodeText } from "./text.ts";
import { zipEntryNames } from "./zip.ts";

const T = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  docm: "application/vnd.ms-word.document.macroEnabled.12",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pptm: "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
  xlsb: "application/vnd.ms-excel.sheet.binary.macroEnabled.12",
};

const odf = new Set([
  "application/epub+zip",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
]);

const textTypes = new Set([
  "text/markdown",
  "text/html",
  "text/csv",
  "text/tab-separated-values",
  "text/vtt",
  "application/x-subrip",
  "message/rfc822",
]);

const extensions: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  html: "text/html",
  htm: "text/html",
  xhtml: "text/html",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  tab: "text/tab-separated-values",
  vtt: "text/vtt",
  srt: "application/x-subrip",
  eml: "message/rfc822",
  mdown: "text/markdown",
  mkd: "text/markdown",
  mkdn: "text/markdown",
};

function unsupported(mediaType: string): ConvertError {
  return new ConvertError("unsupported_media", `Unsupported media type ${mediaType}`, {
    mediaType,
  });
}

function hasUtf16(bytes: Uint8Array, text: string): boolean {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(
    Buffer.from(text, "utf16le"),
  );
}

function detectCfb(bytes: Uint8Array): string {
  if (hasUtf16(bytes, "__substg1.0_") || hasUtf16(bytes, "__properties_version1.0")) {
    return "application/vnd.ms-outlook";
  }
  if (hasUtf16(bytes, "WordDocument")) throw unsupported("application/msword");
  if (hasUtf16(bytes, "Workbook") || hasUtf16(bytes, "Book"))
    throw unsupported("application/vnd.ms-excel");
  if (hasUtf16(bytes, "PowerPoint Document")) throw unsupported("application/vnd.ms-powerpoint");
  throw unsupported("application/x-cfb");
}

/** The `mimetype` entry of an ODF or EPUB container: stored first and uncompressed by specification. */
function mimetypeEntry(bytes: Uint8Array): string | undefined {
  if (bytes.length < 30) return undefined;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x04034b50 || dv.getUint16(8, true) !== 0) return undefined;
  const nameLen = dv.getUint16(26, true);
  const start = 30 + nameLen + dv.getUint16(28, true);
  if (new TextDecoder().decode(bytes.subarray(30, 30 + nameLen)) !== "mimetype") return undefined;
  return new TextDecoder().decode(bytes.subarray(start, start + dv.getUint32(22, true))).trim();
}

function detectZip(bytes: Uint8Array, fallback: string): string {
  let names: string[];
  try {
    names = zipEntryNames(bytes);
  } catch {
    throw unsupported(fallback);
  }
  const has = (n: string) => names.includes(n);
  const under = (p: string) => names.some((n) => n.startsWith(p));
  const macro = has("word/vbaProject.bin") || has("ppt/vbaProject.bin") || has("xl/vbaProject.bin");
  if (has("[Content_Types].xml")) {
    if (under("word/")) return macro ? T.docm : T.docx;
    if (under("ppt/")) return macro ? T.pptm : T.pptx;
    if (has("xl/workbook.bin")) return T.xlsb;
    if (under("xl/")) return macro ? T.xlsm : T.xlsx;
  }
  const declared = mimetypeEntry(bytes);
  if (declared && odf.has(declared)) return declared;
  if (odf.has(fallback)) return fallback;
  throw unsupported(fallback);
}

function isText(bytes: Uint8Array): string | undefined {
  const text = decodeText(bytes);
  return text.slice(0, 8192).includes("\0") ? undefined : text;
}

function sniff(text: string): string | undefined {
  const head = text.replace(/^\uFEFF/, "").trimStart();
  if (head.startsWith("WEBVTT")) return "text/vtt";
  if (/^<!doctype html|^<html[\s>]/i.test(head)) return "text/html";
  if (/^\d+\r?\n\d{1,2}:\d\d:\d\d[,.]\d{3} --> /.test(head)) return "application/x-subrip";
  const block = head.split(/\r?\n\r?\n/, 1)[0] ?? "";
  if (/^from:/im.test(block) && /^(date|subject):/im.test(block) && /^[A-Za-z-]+:/.test(block)) {
    return "message/rfc822";
  }
  return undefined;
}

/** Media type from the bytes; the extension and hint only decide among text formats. Throws `unsupported_media` naming the type. */
export async function detectMediaType(
  bytes: Uint8Array,
  name?: string,
  hints?: Hints,
): Promise<string> {
  const found = await fileTypeFromBuffer(bytes);
  const mime = found?.mime;
  if (mime === "application/pdf" || startsWith(bytes, "%PDF-")) return "application/pdf";
  if (startsWith(bytes, "{\\rtf") || mime === "application/rtf") return "application/rtf";
  const cfb = startsWith(bytes, "\xD0\xCF\x11\xE0");
  if (cfb || mime === "application/x-cfb") return detectCfb(bytes);
  if ((mime && isZipMime(mime)) || (mime === undefined && startsWith(bytes, "PK\x03\x04"))) {
    return detectZip(bytes, mime ?? "application/zip");
  }

  const text = isText(bytes);
  const textish = mime === undefined || mime.startsWith("text/") || /xml|json/.test(mime);
  if (!textish || text === undefined) throw unsupported(mime ?? "application/octet-stream");

  const ext = name?.split(".").pop()?.toLowerCase();
  const byExt = name?.includes(".") && ext ? extensions[ext] : undefined;
  if (byExt) return byExt;
  const hinted = hints?.mediaType?.split(";", 1)[0]?.trim().toLowerCase();
  if (hinted && textTypes.has(hinted)) return hinted;
  const sniffed = sniff(text);
  if (sniffed) return sniffed;
  throw unsupported("text/plain");
}

function startsWith(bytes: Uint8Array, s: string): boolean {
  for (let i = 0; i < s.length; i++) if (bytes[i] !== s.charCodeAt(i)) return false;
  return true;
}

function isZipMime(mime: string): boolean {
  return (
    mime === "application/zip" ||
    odf.has(mime) ||
    mime.startsWith("application/vnd.openxmlformats-officedocument.") ||
    /^application\/vnd\.ms-(word|excel|powerpoint)\..*macroEnabled/i.test(mime)
  );
}
