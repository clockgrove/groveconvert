import type { Nodes, Root } from "mdast";
import type { Warning } from "./document.ts";

/** True for a URL that runs script where it is followed. */
export const unsafeUrl = (url: string): boolean =>
  /^(?:javascript|vbscript):/i.test(
    Array.from(url, (c) => (c.charCodeAt(0) <= 0x20 ? "" : c)).join(""),
  );

export const unsafeUrlWarning = (url: string): Warning => ({
  code: "unsafe_url_removed",
  message: `Dropped the URL "${url.slice(0, 40)}".`,
});

/** Empties the unsafe URLs in the tree's links, images and definitions, and says which. */
export function dropUnsafeUrls(tree: Root): Warning[] {
  const dropped = new Set<string>();
  const visit = (node: Nodes): void => {
    if ("url" in node && unsafeUrl(node.url)) {
      dropped.add(node.url);
      node.url = "";
    }
    if ("children" in node) for (const child of node.children) visit(child);
  };
  visit(tree);
  return [...dropped].map(unsafeUrlWarning);
}
