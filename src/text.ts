import { analyse } from "chardet";

function hasUtf8Bom(bytes: Uint8Array): boolean {
  return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

function bomDecode(bytes: Uint8Array): string | undefined {
  if (hasUtf8Bom(bytes)) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return undefined;
}

/**
 * UTF-16 with no BOM, known by its zero bytes: mostly Latin text has them in nearly every other byte and
 * nowhere else, which neither UTF-8 text nor a binary file does.
 */
function utf16WithoutBom(bytes: Uint8Array): string | undefined {
  const head = bytes.subarray(0, 1024);
  if (bytes.length < 4 || bytes.length % 2 !== 0) return undefined;
  const zeros = [0, 0];
  head.forEach((b, i) => {
    if (b === 0) zeros[i % 2] = (zeros[i % 2] ?? 0) + 1;
  });
  const [even = 0, odd = 0] = zeros;
  const most = (head.length / 2) * 0.7;
  const label =
    odd > most && even === 0 ? "utf-16le" : even > most && odd === 0 ? "utf-16be" : undefined;
  if (!label) return undefined;
  const text = new TextDecoder(label).decode(bytes);
  // Small numbers in a binary file have the same zeros.
  return /[^\P{Cc}\t\n\f\r]/u.test(text) ? undefined : text;
}

/** A decoder for an encoding label, or `undefined` when the Encoding Standard does not know it. */
function decoder(label: string): InstanceType<typeof TextDecoder> | undefined {
  try {
    return new TextDecoder(label);
  } catch {
    return undefined;
  }
}

/**
 * Bytes that are neither UTF-8 nor UTF-16, which are checked before: decoded in the legacy encoding a
 * statistical detector (ICU's, as Apache Tika uses) ranks first among those the Encoding Standard can
 * decode, else windows-1252.
 */
function decodeLegacy(bytes: Uint8Array): string {
  for (const match of analyse(bytes)) {
    // The detector also guesses UTF-16 for random bytes.
    if (match.name.startsWith("UTF-") || match.name === "ASCII") continue;
    const found = decoder(match.name);
    if (found) return found.decode(bytes);
  }
  return new TextDecoder("windows-1252").decode(bytes);
}

function strictUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * Decodes text bytes: a BOM wins, then the `encoding` hint, then UTF-16 without a BOM, then strict
 * UTF-8, then the detected legacy encoding.
 */
export function decodeText(bytes: Uint8Array, encoding?: string): string {
  const bom = bomDecode(bytes);
  if (bom !== undefined) return bom;
  const hinted = encoding ? decoder(encoding) : undefined;
  if (hinted) return hinted.decode(bytes);
  return utf16WithoutBom(bytes) ?? strictUtf8(bytes) ?? decodeLegacy(bytes);
}

/** Keep mail headers ASCII-compatible while preserving MIME body bytes outside UTF-16 input. */
export function mailBytes(bytes: Uint8Array): Uint8Array {
  if (hasUtf8Bom(bytes)) return bytes.subarray(3);
  const text = bomDecode(bytes) ?? utf16WithoutBom(bytes);
  return text === undefined ? bytes : new TextEncoder().encode(text);
}

/** Keep one character per mail byte, decoding only the prefix to check for whitespace. */
export function mboxText(bytes: Uint8Array): string {
  const mail = mailBytes(bytes);
  const buffer = Buffer.from(mail.buffer, mail.byteOffset, mail.byteLength);
  const from = buffer.indexOf("From ");
  if (from > 0) {
    const prefix = strictUtf8(buffer.subarray(0, from)) ?? buffer.toString("latin1", 0, from);
    if (prefix.trimStart() === "") return buffer.toString("latin1", from);
  }
  return buffer.toString("latin1");
}

/** The charset a `<meta>` in the first 1024 bytes declares (the WHATWG prescan's reach). */
function declaredCharset(bytes: Uint8Array): string | undefined {
  const head = new TextDecoder("windows-1252")
    .decode(bytes.subarray(0, 1024))
    .replace(/<!--[\s\S]*?-->/g, "");
  for (const meta of head.matchAll(/<meta\b[^>]*>/gi)) {
    const label = /\bcharset\s*=\s*["']?\s*([^\s"'/>;]+)/i.exec(meta[0])?.[1];
    if (label && decoder(label)) return label;
  }
  return undefined;
}

/**
 * Decodes HTML bytes by the WHATWG encoding sniffing order: a BOM, then the `encoding` hint,
 * then the `<meta>` charset, then UTF-16 without a BOM, then strict UTF-8, then detection. A declared UTF-8 (or UTF-16,
 * which the standard reads as UTF-8) that the bytes are not is a mislabel, so detection decides.
 */
export function decodeHtml(bytes: Uint8Array, encoding?: string): string {
  const bom = bomDecode(bytes);
  if (bom !== undefined) return bom;
  const hinted = encoding ? decoder(encoding) : undefined;
  if (hinted) return hinted.decode(bytes);
  const declared = declaredCharset(bytes);
  const name = declared ? decoder(declared)?.encoding : undefined;
  if (name && !["utf-8", "utf-16le", "utf-16be"].includes(name)) {
    return new TextDecoder(name === "x-user-defined" ? "windows-1252" : name).decode(bytes);
  }
  return utf16WithoutBom(bytes) ?? strictUtf8(bytes) ?? decodeLegacy(bytes);
}
