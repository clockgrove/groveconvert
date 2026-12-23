import { createHash } from "node:crypto";
import type { Nodes } from "mdast";
import type { ConverterResult } from "./converter.ts";
import type { Asset } from "./document.ts";

/** The usual extension of a type whose subtype is not one. */
const extensions: Record<string, string> = {
  "application/gzip": "gz",
  "application/javascript": "js",
  "application/msword": "doc",
  "application/octet-stream": "bin",
  "application/vnd.ms-excel": "xls",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "image/jpeg": "jpg",
  "image/vnd.microsoft.icon": "ico",
  "image/x-icon": "ico",
  "text/calendar": "ics",
  "text/javascript": "js",
  "text/markdown": "md",
  "text/plain": "txt",
  "video/quicktime": "mov",
};

const extensionOf = (mediaType: string): string =>
  extensions[mediaType] ?? /\/(?:x-)?([a-z0-9]+)(?:\+[a-z]+)?$/.exec(mediaType)?.[1] ?? "bin";

const hexDigit = (code: number | undefined): number =>
  code === undefined ? Number.NaN : Number.parseInt(String.fromCharCode(code), 16);

/** The bytes of percent-encoded text. A `%` that no two hex digits follow stays as it is. */
function percentDecode(text: string): Buffer {
  const bytes = Buffer.from(text, "utf8");
  if (!text.includes("%")) return bytes;
  let to = 0;
  for (let from = 0; from < bytes.length; from++) {
    let byte = bytes[from] as number;
    if (byte === 0x25) {
      const value = hexDigit(bytes[from + 1]) * 16 + hexDigit(bytes[from + 2]);
      if (!Number.isNaN(value)) {
        byte = value;
        from += 2;
      }
    }
    bytes[to++] = byte;
  }
  return bytes.subarray(0, to);
}

const isDataUrl = (url: string): boolean => /^\s*data:/i.test(url);

/** The media type and bytes of a `data:` URL, or undefined for any other URL. */
function readDataUrl(url: string): { mediaType: string; bytes: Uint8Array } | undefined {
  if (!isDataUrl(url)) return undefined;
  const comma = url.indexOf(",");
  if (comma < 0) return undefined;
  const [type = "", ...parameters] = url.slice(url.indexOf(":") + 1, comma).split(";");
  const body = percentDecode(url.slice(comma + 1));
  const base64 = parameters.some((p) => p.trim().toLowerCase() === "base64");
  return {
    mediaType: /^[\w.+-]+\/[\w.+-]+$/.test(type.trim()) ? type.trim().toLowerCase() : "text/plain",
    bytes: base64 ? Buffer.from(body.toString("latin1"), "base64") : body,
  };
}

/**
 * Lists each file written into the tree as a `data:` URL, such as a picture in a web page, in the
 * result's assets, and puts the asset's name where the data was. Equal files share one asset.
 */
export function takeDataUrls(result: ConverterResult, keepBytes: boolean): void {
  const ids = new Set(result.assets.map((a) => a.id));
  const names = new Set(result.assets.map((a) => a.name));
  const taken = new Map<string, string>();
  const added: Asset[] = [];
  let count = 0;

  const take = (url: string, anchor: string | undefined): string | undefined => {
    const file = readDataUrl(url);
    if (!file) return undefined;
    const { mediaType, bytes } = file;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const known = taken.get(`${mediaType} ${sha256}`);
    if (known !== undefined) return known;
    const stem = mediaType.startsWith("image/") ? "image" : "file";
    let id: string;
    let name: string;
    do {
      count++;
      id = `embedded${count}`;
      name = `${stem}${count}.${extensionOf(mediaType)}`;
    } while (ids.has(id) || names.has(name));
    taken.set(`${mediaType} ${sha256}`, name);
    added.push({
      id,
      name,
      mediaType,
      byteLength: bytes.byteLength,
      sha256,
      ...(anchor === undefined ? {} : { anchor }),
    });
    if (keepBytes) {
      result.assetBytes ??= new Map();
      result.assetBytes.set(sha256, bytes);
    }
    return name;
  };

  // Where each reference is first used, and the addresses that no asset may be named after.
  const used = new Map<string, string | undefined>();
  const scan = (node: Nodes, outer: string | undefined): void => {
    const anchor = node.data?.anchors?.[0] ?? outer;
    if ("url" in node && !isDataUrl(node.url)) names.add(node.url);
    if (node.type === "imageReference" || node.type === "linkReference") {
      if (!used.has(node.identifier)) used.set(node.identifier, anchor);
    }
    if ("children" in node) for (const child of node.children) scan(child, anchor);
  };
  scan(result.tree, undefined);

  const visit = (node: Nodes, outer: string | undefined): void => {
    const anchor = node.data?.anchors?.[0] ?? outer;
    if ("url" in node) {
      const { url } = node;
      const at = node.type === "definition" ? (used.get(node.identifier) ?? anchor) : anchor;
      const name = take(url, at);
      if (name !== undefined) {
        node.url = name;
        if (node.type === "link") {
          // A bare address shows itself.
          for (const c of node.children) if (c.type === "text" && c.value === url) c.value = name;
        }
      }
    }
    if ("children" in node) for (const child of node.children) visit(child, anchor);
  };
  visit(result.tree, undefined);
  if (added.length > 0) result.assets = [...result.assets, ...added];
}
