import { fileTypeFromBuffer } from "file-type";
import type { Hints } from "./converter.ts";
import { readCfb } from "./cfb.ts";
import { ConvertError } from "./errors.ts";
import { decodeText, mboxText } from "./text.ts";
import { zipEntryNames } from "./zip.ts";

const T = {
  doc: "application/msword",
  ppt: "application/vnd.ms-powerpoint",
  xls: "application/vnd.ms-excel",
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
  "text/plain",
  "application/json",
  "application/xml",
  "application/yaml",
  "text/calendar",
  "application/mbox",
]);

const rasterImagesAndMedia = new Set([
  "audio/wav",
  "audio/mpeg",
  "audio/mp4",
  "audio/aac",
  "audio/aiff",
  "audio/amr",
  "audio/flac",
  "audio/ogg",
  "audio/x-caf",
  "audio/x-ms-wma",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
  "video/x-msvideo",
  "video/x-ms-wmv",
  "video/x-flv",
  "video/mpeg",
  "video/mp2t",
  "video/ogg",
  "video/3gpp",
  "image/png",
  "image/jpeg",
  "image/tiff",
  "image/webp",
  "image/bmp",
  "image/gif",
  "image/avif",
  "image/heic",
  "image/heif",
]);

/** Other names for a type in the set above. */
const sameType: Record<string, string> = {
  "audio/x-m4a": "audio/mp4",
  "audio/ogg; codecs=opus": "audio/ogg",
  "audio/x-ms-asf": "audio/x-ms-wma",
  "video/x-m4v": "video/mp4",
  "video/matroska": "video/x-matroska",
  "video/vnd.avi": "video/x-msvideo",
  "video/x-ms-asf": "video/x-ms-wmv",
  "application/vnd.ms-asf": "video/x-ms-wmv",
  "video/MP1S": "video/mpeg",
  "video/MP2P": "video/mpeg",
  "video/3gpp2": "video/3gpp",
};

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
  json: "application/json",
  jsonl: "application/json",
  ndjson: "application/json",
  geojson: "application/json",
  xml: "application/xml",
  xsd: "application/xml",
  xsl: "application/xml",
  rss: "application/xml",
  atom: "application/xml",
  yaml: "application/yaml",
  yml: "application/yaml",
  ics: "text/calendar",
  mbox: "application/mbox",
};

/** Control characters that no text needs. A text may hold stray ones, such as a bell in a log. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: finding them is the point
const control = /[\x00-\x08\x0e-\x1a\x1c-\x1f\x7f]/g;

/**
 * How a file that is made of text, but is still what its signature says, goes on after the few letters that
 * `file-type` looks at. No ordinary text opens like this.
 */
const writtenAsText = [
  /^!<arch>\n/,
  // An AMR stream may hold only no-data frames, each the character `|`.
  /^#!AMR(?:-WB)?\n/,
  // PostScript has `%!` alone on its line, or a known word after it, or drawing operators further on.
  /^%!(?: ?PS-|PS|Adobe|FontType|[ \t]*[\r\n])/,
  /^%![\s\S]*\b(?:findfont|gsave|lineto|moveto|setfont|showpage)\b/,
  /^%PDF-/,
  /^-----BEGIN PGP MESSAGE-----/,
  /^BZh[1-9]1AY&SY/,
  /^REGEDIT4\r\n/,
  /^Windows Registry Editor Version 5\.00\r\n/,
  /^solid [^\r\n]*[\r\n]\s*(?:facet\s+normal|endsolid)\s/i,
  /^\{\\rtf/,
];

/** With a text declaration, look past the opening letters for evidence of the format. */
const declaredTextExceptions = [
  /^!<arch>\n[^\n]{58}`\n/,
  /^#!AMR(?:-WB)?\n\|+$/,
  /^%![\s\S]*(?:[\r\n]%%\w+:|\)\s*(?:print|show)\b|\b(?:findfont|gsave|lineto|moveto|setfont|showpage)\b)/,
  // Keep a cut-off version line, or look for an indirect object or end marker.
  /^%PDF-\d\.\d[ \t]*(?:\r\n?|\n)(?:$|[\s\S]*?(?:\b\d+\s+\d+\s+obj\b|%%EOF))/,
  /^-----BEGIN PGP MESSAGE-----\r?\n(?:[\w-]+:[^\r\n]*\r?\n)*[ \t]*\r?\n[A-Za-z0-9+/]{4,}={0,2}\r?\n/,
  /^(?:REGEDIT4|Windows Registry Editor Version 5\.00)\r?\n\s*\[.+\]/,
  /^solid ([^\r\n]*)[\r\n]+\s*(?:facet\s+normal\s+[-+.\d]|endsolid(?: \1)?[ \t]*(?:[\r\n]|$))/i,
  /^\{\\rtf\d*\b\s*\\[a-z]+/,
];

const binaryExtensions = new Set(
  "pdf doc docx docm ppt pptx pptm xls xlsx xlsm xlsb odt ods odp epub msg png jpg jpeg tif tiff webp bmp gif avif heic zip tar gz tgz mp3 mp4 wav m4a m4b m4v mov aac aif aiff amr flac ogg oga opus ogv caf wma wmv webm mkv mka avi flv mpg mpeg m2ts 3gp".split(
    " ",
  ),
);

function unsupported(mediaType: string): ConvertError {
  return new ConvertError("unsupported_media", `Unsupported media type ${mediaType}`, {
    mediaType,
  });
}

function detectCfb(bytes: Uint8Array): string {
  const names = readCfb(bytes)?.entries.map((e) => e.name);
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
  if (has("WordDocument")) return T.doc;
  if (has("PowerPoint Document")) return T.ppt;
  if (has("Workbook")) return T.xls;
  // Excel 95 and older.
  if (has("Book")) throw unsupported(T.xls);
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
  // Apple iWork, and Office Open XML packages of other kinds, are documents rather than archives.
  const iwork = names.some((n) => n.endsWith(".iwa") || n === "Index.zip" || n === "index.apxl");
  if (fallback === "application/zip" && !iwork && !has("[Content_Types].xml") && !declared) {
    return fallback;
  }
  throw unsupported(fallback);
}

function isText(bytes: Uint8Array, encoding?: string): string | undefined {
  const text = decodeText(bytes, encoding);
  return text.slice(0, 8192).includes("\0") ? undefined : text;
}

/** About one in nine random bytes is a control character, so one in twenty is too many for a text. A short text may still hold one. */
function tooManyControls(head: string): boolean {
  const strays = head.match(control)?.length ?? 0;
  return strays * (strays === 1 ? 10 : 20) > head.length;
}

// Minimal RTF can contain only plain text. Its outer group may end beyond the sample.
function hasCompleteRtfGroup(bytes: Uint8Array): boolean {
  let depth = 1;
  for (let i = 5; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte === 0x5c)
      i++; // Skip an escaped brace or backslash.
    else if (byte === 0x7b) depth++;
    else if (byte === 0x7d && --depth === 0) {
      for (const trailing of bytes.subarray(i + 1)) {
        if (trailing !== 32 && trailing !== 9 && trailing !== 10 && trailing !== 13) return false;
      }
      return true;
    }
  }
  return false;
}

/**
 * Whether bytes that open with a binary format's signature are a text all the same. Many signatures are a few
 * letters that a text can hold in the same place, such as `BM` or a `G` at bytes 0 and 188. The binary formats
 * have a zero byte or many control characters near the start.
 */
function isTextDespiteSignature(
  bytes: Uint8Array,
  encoding: string | undefined,
  declaration: "none" | "hint" | "explicit",
  strict = false,
): boolean {
  const head = bytes.subarray(0, 8192);
  const declared = declaration !== "none";
  const formats =
    declaration === "explicit" ? [] : declared ? declaredTextExceptions : writtenAsText;
  const isFormat = (text: string) => formats.some((format) => format.test(text));
  // Every encoding but UTF-16 keeps control characters as they are, so there is no need to know which one it
  // is: for a short text that is only a guess.
  const latin = new TextDecoder("latin1").decode(head);
  if (isFormat(latin.replace(/^\xEF\xBB\xBF/, ""))) return false;
  if (declaration === "hint" && /^\{\\rtf\d+\b/.test(latin) && hasCompleteRtfGroup(bytes))
    return false;
  // The ZIP marker itself contains two controls, even in a short note.
  const body = declared && latin.startsWith("PK\x03\x04") ? latin.slice(4) : latin;
  if (!head.includes(0) && !tooManyControls(body)) {
    if (!strict) return true;
    // A compressed stream can be short or start beyond the sample. Scan in bounded chunks.
    if (body.search(control) !== -1) return false;
    const decoder = new TextDecoder("latin1");
    for (let i = head.length; i < bytes.length; i += 8192) {
      if (decoder.decode(bytes.subarray(i, i + 8192)).search(control) !== -1) return false;
    }
    return true;
  }
  // UTF-16. Any bytes can be read as that, so it may hold nothing that is not a character.
  return [encoding, undefined].some((label) => {
    let text = decodeText(head, label);
    // The cut may split the last character.
    if (bytes.length > head.length) text = text.slice(0, -1);
    const alien = /[\0\x80-\x9f\p{Cn}\p{Co}\uFFFD]/u;
    if (isFormat(text) || alien.test(text) || tooManyControls(text)) return false;
    return !strict || decodeText(bytes, label).search(control) === -1;
  });
}

function sniff(text: string, bytes: Uint8Array): string | undefined {
  const head = text.trimStart();
  if (head.startsWith("WEBVTT")) return "text/vtt";
  if (/^BEGIN:VCALENDAR\s/i.test(head)) return "text/calendar";
  if (
    text.includes("From ") &&
    /^From [^\r\n]*\d{4}[^\r\n]*\r?\n[A-Za-z-]+:/.test(mboxText(bytes))
  ) {
    return "application/mbox";
  }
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

function hintedType(hints?: Hints): string | undefined {
  return hints?.mediaType?.split(";", 1)[0]?.trim().toLowerCase();
}

/** Media type from the bytes (PDF, RTF, Office, legacy Office, ODF, EPUB, MSG, PNG, JPEG, TIFF, WebP, BMP, GIF, AVIF, HEIC and HEIF, and audio and video such as WAV, MP3, M4A, MP4, MOV and WebM); a text that only happens to open with a few letters of a signature stays a text; the extension and hint only decide among text formats, which include SVG; a text with neither is `text/plain`. Throws `unsupported_media` naming the type. */
export async function detectMediaType(
  bytes: Uint8Array,
  name?: string,
  hints?: Hints,
): Promise<string> {
  return detectForConverter(bytes, name, hints, undefined);
}

/** Only a caller naming a converter can settle an ambiguity between two textual interpretations. */
export async function detectForConverter(
  bytes: Uint8Array,
  name: string | undefined,
  hints: Hints | undefined,
  accepts: readonly string[] | undefined,
): Promise<string> {
  const found = await fileTypeFromBuffer(bytes);
  const signed = found && (sameType[found.mime] ?? found.mime);
  const ext = name?.split(".").pop()?.toLowerCase();
  const byExt = name?.includes(".") && ext ? extensions[ext] : undefined;
  const hinted = hintedType(hints);
  const byHint = hinted && textTypes.has(hinted) ? hinted : undefined;
  const declared = Boolean(byExt || byHint || (name?.includes(".") && ext === "txt"));

  // These signatures also cover short or damaged files that file-type may miss.
  const prefix = prefixType(bytes, signed);
  const candidate = prefix ?? signed;
  const binary = candidate && !isTextual(candidate);
  const explicit = byHint && accepts?.includes(byHint);
  if (explicit && isTextDespiteSignature(bytes, hints?.encoding, "explicit", Boolean(binary))) {
    return byHint;
  }
  if (prefix === "application/pdf" && (hinted === prefix || name?.toLowerCase().endsWith(".pdf"))) {
    return prefix;
  }
  const prose =
    (declared || !prefix) &&
    binary &&
    isTextDespiteSignature(bytes, hints?.encoding, declared ? "hint" : "none");
  const mime = prose ? undefined : candidate;
  if (mime === "application/pdf" || mime === "application/rtf") return mime;
  if (mime === "application/x-cfb") return detectCfb(bytes);
  if (mime && isZipMime(mime)) return detectZip(bytes, mime);
  if (mime && rasterImagesAndMedia.has(mime)) return mime;
  if (mime === "application/x-tar" || mime === "application/gzip") return mime;

  const text = isText(bytes, hints?.encoding);
  const textish = mime === undefined || isTextual(mime);
  if (!textish || text === undefined) throw unsupported(mime ?? "application/octet-stream");

  if (byExt) return byExt;
  if (byHint) return byHint;
  if (declared && prose) return "text/plain";
  const sniffed = sniff(text, bytes);
  if (sniffed) return sniffed;
  if (tooManyControls(text.slice(0, 8192))) throw unsupported("application/octet-stream");
  // A known binary extension on something else means a damaged file, not a text.
  if (ext && binaryExtensions.has(ext)) throw unsupported("application/octet-stream");
  if (/^<\?xml\s/.test(text.trimStart())) return "application/xml";
  return "text/plain";
}

function prefixType(bytes: Uint8Array, signed?: string): string | undefined {
  if (startsWith(bytes, "%PDF-")) return "application/pdf";
  if (startsWith(bytes, "{\\rtf")) return "application/rtf";
  if (startsWith(bytes, "\xD0\xCF\x11\xE0")) return "application/x-cfb";
  if (startsWith(bytes, "PK\x03\x04")) return signed ?? "application/zip";
  return undefined;
}

function startsWith(bytes: Uint8Array, s: string): boolean {
  for (let i = 0; i < s.length; i++) if (bytes[i] !== s.charCodeAt(i)) return false;
  return true;
}

/** `openxmlformats` types hold "xml" too, but `isZipMime` takes those first. */
function isTextual(mime: string): boolean {
  return mime.startsWith("text/") || /xml|json/.test(mime);
}

function isZipMime(mime: string): boolean {
  return (
    mime === "application/zip" ||
    odf.has(mime) ||
    mime.startsWith("application/vnd.openxmlformats-officedocument.") ||
    /^application\/vnd\.ms-(word|excel|powerpoint)\..*macroEnabled/i.test(mime)
  );
}
