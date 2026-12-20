import { decodeText } from "./text.ts";

const href = /\bhref\s*=\s*(["'])([^"']*)/gi;
const cssUrl = /\burl\(([^)]*)/gi;
const embedded = /^data:image\/(?:png|jpeg|gif|webp);/i;

/** Whether a reference stays inside the file: a fragment, or an embedded raster image. */
const internal = (target: string): boolean => {
  const t = target.trim().replace(/^["']|["']$/g, "");
  return t.startsWith("#") || embedded.test(t);
};

/**
 * The first reference in an SVG that a renderer could follow out of the file (an `href` or CSS `url()`
 * naming a path or URL, `@import`, or an entity declaration that could expand into one); undefined when there is none.
 */
export function svgExternalReference(bytes: Uint8Array): string | undefined {
  const text = decodeText(bytes);
  if (/<!ENTITY/i.test(text)) return "an entity declaration";
  if (/@import/i.test(text)) return "a CSS @import";
  for (const m of text.matchAll(href)) {
    if (!internal(m[2] ?? "")) return `href="${(m[2] ?? "").slice(0, 80)}"`;
  }
  for (const m of text.matchAll(cssUrl)) {
    if (!internal(m[1] ?? "")) return `url(${(m[1] ?? "").slice(0, 80)})`;
  }
  return undefined;
}
