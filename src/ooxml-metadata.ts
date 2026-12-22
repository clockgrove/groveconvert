import type { DocumentMetadata } from "./document.ts";
import { unescapeXml } from "./xml.ts";

/** The text of each `name` element, prefix included, that is not empty. */
export function tagTexts(xml: string, name: string): string[] {
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "g");
  return [...xml.matchAll(re)].map((m) => unescapeXml((m[1] ?? "").trim())).filter((t) => t !== "");
}

/** RFC 3339 from the date forms found in package metadata, or undefined. */
export function rfc3339(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (/^\d{4}-\d\d-\d\d$/.test(value)) return `${value}T00:00:00Z`;
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?)(Z|[+-]\d\d:\d\d)?$/.exec(value);
  if (!m) return undefined;
  const out = `${m[1]}${m[2] ?? "Z"}`;
  return Number.isNaN(Date.parse(out)) ? undefined : out;
}

/** Title, authors, language and dates from `docProps/core.xml` of an Office Open XML package. */
export function coreMetadata(core: string): Omit<DocumentMetadata, "mediaType"> {
  const title = tagTexts(core, "dc:title")[0];
  const authors = tagTexts(core, "dc:creator");
  const language = tagTexts(core, "dc:language")[0];
  const created = rfc3339(tagTexts(core, "dcterms:created")[0]);
  const modified = rfc3339(tagTexts(core, "dcterms:modified")[0]);
  return {
    ...(title ? { title } : {}),
    ...(authors.length > 0 ? { authors } : {}),
    ...(language ? { language } : {}),
    ...(created ? { created } : {}),
    ...(modified ? { modified } : {}),
  };
}
