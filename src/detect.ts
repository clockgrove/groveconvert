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
  "image/svg+xml",
]);

const rasterImagesAndMedia = new Set([
  "audio/wav",
  "audio/mpeg",
  "video/mp4",
  "image/png",
  "image/jpeg",
  "image/tiff",
  "image/webp",
  "image/bmp",
  "image/gif",
  "image/avif",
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
  svg: "image/svg+xml",
};

function unsupported(mediaType: string): ConvertError {
  return new ConvertError("unsupported_media", `Unsupported media type ${mediaType}`, {
    mediaType,
  });
}

const END_OF_CHAIN = 0xfffffffe;

/** Entry names from a compound file's directory, or undefined when the structure does not read. */
export function cfbEntryNames(bytes: Uint8Array): string[] | undefined {
  if (bytes.length < 512) return undefined;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const shift = dv.getUint16(0x1e, true);
  if (shift !== 9 && shift !== 12) return undefined;
  const size = 1 << shift;
  const sector = (n: number): number | undefined => {
    const at = (n + 1) * size;
    return at + size <= bytes.length ? at : undefined;
  };
  // FAT sector numbers: 109 in the header, the rest in the DIFAT chain.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) fatSectors.push(dv.getUint32(0x4c + i * 4, true));
  const seen = new Set<number>();
  for (let n = dv.getUint32(0x44, true); n < END_OF_CHAIN && !seen.has(n); ) {
    seen.add(n);
    const at = sector(n);
    if (at === undefined) return undefined;
    for (let i = 0; i < size / 4 - 1; i++) fatSectors.push(dv.getUint32(at + i * 4, true));
    n = dv.getUint32(at + size - 4, true);
  }
  const fatCount = dv.getUint32(0x2c, true);
  const fat = fatSectors.slice(0, fatCount).map(sector);
  if (fat.some((at) => at === undefined)) return undefined;
  const next = (n: number): number | undefined => {
    const at = fat[Math.floor((n * 4) / size)];
    return at === undefined ? undefined : dv.getUint32(at + ((n * 4) % size), true);
  };
  const names: string[] = [];
  const visited = new Set<number>();
  for (
    let n: number | undefined = dv.getUint32(0x30, true);
    n !== undefined && n < END_OF_CHAIN;
  ) {
    if (visited.has(n)) return undefined;
    visited.add(n);
    const at = sector(n);
    if (at === undefined) return undefined;
    for (let e = at; e < at + size; e += 128) {
      const length = dv.getUint16(e + 0x40, true);
      if (bytes[e + 0x42] === 0 || length < 2 || length > 64) continue;
      names.push(Buffer.from(bytes.subarray(e, e + length - 2)).toString("utf16le"));
    }
    n = next(n);
  }
  return names;
}

function detectCfb(bytes: Uint8Array): string {
  const names = cfbEntryNames(bytes);
  if (!names) throw unsupported("application/x-cfb");
  const has = (name: string) => names.includes(name);
  if (has("EncryptedPackage")) {
    throw new ConvertError("input_refused", "the Office file is encrypted", {
      reason: "encrypted",
    });
  }
  if (names.some((n) => n.startsWith("__substg1.0_")) || has("__properties_version1.0")) {
    return "application/vnd.ms-outlook";
  }
  if (has("WordDocument")) throw unsupported("application/msword");
  if (has("PowerPoint Document")) throw unsupported("application/vnd.ms-powerpoint");
  if (has("Workbook") || has("Book")) throw unsupported("application/vnd.ms-excel");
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

function isText(bytes: Uint8Array, encoding?: string): string | undefined {
  const text = decodeText(bytes, encoding);
  return text.slice(0, 8192).includes("\0") ? undefined : text;
}

function sniff(text: string): string | undefined {
  const head = text.replace(/^\uFEFF/, "").trimStart();
  if (head.startsWith("WEBVTT")) return "text/vtt";
  const prolog = /^(?:<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!doctype[^>[]*(?:\[[^\]]*\][^>]*)?>)\s*/i;
  let rest = head;
  for (let m = prolog.exec(rest); m; m = prolog.exec(rest)) rest = rest.slice(m[0].length);
  if (/^<svg[\s>/]/.test(rest)) return "image/svg+xml";
  if (/^<!doctype html|^<html[\s>]/i.test(head)) return "text/html";
  if (/^\d+\r?\n\d{1,2}:\d\d:\d\d[,.]\d{3} --> /.test(head)) return "application/x-subrip";
  const block = head.split(/\r?\n\r?\n/, 1)[0] ?? "";
  if (/^from:/im.test(block) && /^(date|subject):/im.test(block) && /^[A-Za-z-]+:/.test(block)) {
    return "message/rfc822";
  }
  return undefined;
}

/** Media type from the bytes (PDF, RTF, Office, ODF, EPUB, MSG, PNG, JPEG, TIFF, WebP, BMP, GIF, AVIF, WAV, MP3, MP4); the extension and hint only decide among text formats, which include SVG. Throws `unsupported_media` naming the type. */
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
  if (mime && rasterImagesAndMedia.has(mime)) return mime;

  const text = isText(bytes, hints?.encoding);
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
