import { createHash } from "node:crypto";
import type { Nodes } from "mdast";
import type { ConverterResult } from "./converter.ts";
import type { Asset } from "./document.ts";

/** The media type and bytes of a `data:` URL, or undefined for any other URL. */
function readDataUrl(url: string): { mediaType: string; bytes: Uint8Array } | undefined {
  if (!/^\s*data:/i.test(url)) return undefined;
  const comma = url.indexOf(",");
  if (comma < 0) return undefined;
  const [type = "", ...parameters] = url.slice(url.indexOf(":") + 1, comma).split(";");
  let body = url.slice(comma + 1);
  if (body.includes("%")) {
    try {
      body = decodeURIComponent(body);
    } catch {
      // Not percent-encoded text after all, so it is read as it stands.
    }
  }
  const base64 = parameters.some((p) => p.trim().toLowerCase() === "base64");
  return {
    mediaType: /^[\w.+-]+\/[\w.+-]+$/.test(type.trim()) ? type.trim().toLowerCase() : "text/plain",
    bytes: Buffer.from(body, base64 ? "base64" : "utf8"),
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
    const [kind, subtype = ""] = mediaType.split("/");
    const extension = /^[a-z0-9]+/.exec(subtype)?.[0] ?? "bin";
    let id: string;
    let name: string;
    do {
      count++;
      id = `embedded${count}`;
      name = `${kind === "image" ? "image" : "file"}${count}.${extension}`;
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

  const visit = (node: Nodes, outer: string | undefined): void => {
    const anchor = node.data?.anchors?.[0] ?? outer;
    if ("url" in node) node.url = take(node.url, anchor) ?? node.url;
    if ("children" in node) for (const child of node.children) visit(child, anchor);
  };
  visit(result.tree, undefined);
  if (added.length > 0) result.assets = [...result.assets, ...added];
}
