import { analyse } from "chardet";

function bomDecode(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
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

/** A decoder for an encoding label, or `undefined` when the Encoding Standard does not know it. */
function decoder(label: string): InstanceType<typeof TextDecoder> | undefined {
  try {
    return new TextDecoder(label);
  } catch {
    return undefined;
  }
}

/**
 * Bytes that are not UTF-8: decoded in the legacy encoding a statistical detector (ICU's, as
 * Apache Tika uses) ranks first among those the Encoding Standard can decode, else windows-1252.
 */
function decodeLegacy(bytes: Uint8Array): string {
  for (const match of analyse(bytes)) {
    if (match.name === "UTF-8" || match.name === "ASCII") continue;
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
 * Decodes text bytes: a BOM wins, then the `encoding` hint, then strict UTF-8, then the
 * detected legacy encoding.
 */
export function decodeText(bytes: Uint8Array, encoding?: string): string {
  const bom = bomDecode(bytes);
  if (bom !== undefined) return bom;
  const hinted = encoding ? decoder(encoding) : undefined;
  if (hinted) return hinted.decode(bytes);
  return strictUtf8(bytes) ?? decodeLegacy(bytes);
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
 * then the `<meta>` charset, then strict UTF-8, then detection. A declared UTF-8 (or UTF-16,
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
  return strictUtf8(bytes) ?? decodeLegacy(bytes);
}
