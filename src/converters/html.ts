import type {
  Element,
  ElementContent,
  Root as HastRoot,
  RootContent as HastRootContent,
} from "hast";
import { fromHtml } from "hast-util-from-html";
import { toMdast } from "hast-util-to-mdast";
import type { Nodes, Root, RootContent } from "mdast";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { Warning } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { decodeText } from "../text.ts";

export const htmlMediaType = "text/html";

const rfc3339 = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i;
const bareDate = /^\d{4}-\d\d-\d\d$/;

/** An RFC 3339 date-time for `value` when it is one (a bare date gets midnight UTC), else undefined. */
export function toRfc3339(value: string): string | undefined {
  const v = value.trim();
  const candidate = bareDate.test(v) ? `${v}T00:00:00Z` : v;
  return rfc3339.test(candidate) && !Number.isNaN(Date.parse(candidate)) ? candidate : undefined;
}

/** Plain text of an mdast node. */
export function plainText(node: Nodes): string {
  if ("value" in node && typeof node.value === "string") return node.value;
  if ("children" in node) return node.children.map((c) => plainText(c)).join("");
  return "";
}

/**
 * Gives every top-level block the `{ section }` anchor of the section it is in. A heading
 * starts a section named by its path of enclosing headings joined with " > ". Blocks
 * before the first heading get none.
 */
export function anchorSections(tree: Root, book: AnchorBook): void {
  const path: Array<{ depth: number; text: string }> = [];
  let current: string | undefined;
  for (const block of tree.children) {
    if (block.type === "heading") {
      while (path.length > 0 && (path.at(-1)?.depth ?? 0) >= block.depth) path.pop();
      path.push({ depth: block.depth, text: plainText(block).replace(/\s+/g, " ").trim() });
      current = path.map((p) => p.text).join(" > ");
    }
    if (current !== undefined) anchorBlock(block, book.add({ section: current }));
  }
}

const removedTags = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "iframe",
  "object",
  "embed",
  "frame",
  "frameset",
  "link",
  "meta",
  "base",
  "title",
]);
const scriptTags = new Set([
  "script",
  "noscript",
  "template",
  "iframe",
  "object",
  "embed",
  "frame",
  "frameset",
]);

const hiddenStyle =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:\.0+)?[a-z%]*|opacity\s*:\s*0(?:\.0+)?)\s*(?:!\s*important\s*)?(?:;|$)/i;

function isHidden(el: Element): boolean {
  const p = el.properties;
  if (p.hidden !== undefined && p.hidden !== false) return true;
  if (String(p.ariaHidden).toLowerCase() === "true") return true;
  return typeof p.style === "string" && hiddenStyle.test(p.style);
}

const unsafeUrl = (url: string): boolean =>
  /^(?:javascript|vbscript):/i.test(
    Array.from(url, (c) => (c.charCodeAt(0) <= 0x20 ? "" : c)).join(""),
  );

interface Collected {
  title?: string;
  language?: string;
  authors: string[];
  created?: string;
  modified?: string;
}

const textOf = (node: ElementContent | HastRootContent): string =>
  node.type === "text"
    ? node.value
    : node.type === "element"
      ? node.children.map(textOf).join("")
      : "";

function collect(node: HastRoot | Element, into: Collected): void {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    const p = child.properties;
    if (child.tagName === "html" && typeof p.lang === "string" && p.lang && !into.language) {
      into.language = p.lang;
    } else if (child.tagName === "title" && into.title === undefined) {
      const t = textOf(child).replace(/\s+/g, " ").trim();
      if (t) into.title = t;
    } else if (child.tagName === "meta" && typeof p.content === "string") {
      const key = String(p.name ?? p.property ?? "").toLowerCase();
      const content = p.content.trim();
      if (key === "author" && content) into.authors.push(content);
      else if (["date", "article:published_time"].includes(key))
        into.created ??= toRfc3339(content);
      else if (["article:modified_time", "last-modified"].includes(key))
        into.modified ??= toRfc3339(content);
    }
    collect(child, into);
  }
}

function neutralise(node: HastRoot | Element, found: Set<string>, unsafe: Set<string>): void {
  node.children = node.children.filter((child) => {
    if (child.type !== "element") return child.type !== "comment";
    const tag = child.tagName;
    if (scriptTags.has(tag)) {
      found.add("script");
      return false;
    }
    if (tag === "input" && String(child.properties.type).toLowerCase() === "hidden") {
      found.add("hidden");
      return false;
    }
    if (removedTags.has(tag)) return false;
    if (isHidden(child)) {
      found.add("hidden");
      return false;
    }
    const p = child.properties;
    if (tag === "a" && typeof p.href === "string" && unsafeUrl(p.href)) {
      unsafe.add(p.href);
      delete p.href;
      child.tagName = "span";
    }
    if (tag === "img" && typeof p.src === "string" && unsafeUrl(p.src)) {
      unsafe.add(p.src);
      return false;
    }
    neutralise(child, found, unsafe);
    return true;
  });
}

interface Range {
  start: number;
  end: number;
}

function collectIds(node: HastRoot | Element, into: Array<Range & { id: string }>): void {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    const id = child.properties.id;
    const { start, end } = child.position ?? {};
    if (typeof id === "string" && id && start?.offset !== undefined && end?.offset !== undefined) {
      into.push({ id, start: start.offset, end: end.offset });
    }
    collectIds(child, into);
  }
}

function firstHeading(tree: Root): string | undefined {
  for (const block of tree.children) {
    if (block.type === "heading" && block.depth === 1) {
      const t = plainText(block).replace(/\s+/g, " ").trim();
      if (t) return t;
    }
  }
  return undefined;
}

/**
 * Converts HTML to an mdast tree whose blocks carry `{ section }` and `{ fragment }` anchors.
 * Scripts, styles, embedded content and hidden text are removed before conversion and
 * nothing is fetched. hast-util-to-mdast drops element ids but keeps source positions, so a
 * block gets the fragment of every id-bearing element whose source range overlaps its own.
 */
export function htmlToMdast(
  html: string,
  book: AnchorBook,
): {
  tree: Root;
  title?: string;
  language?: string;
  authors?: string[];
  created?: string;
  modified?: string;
  warnings: Warning[];
} {
  const hast = fromHtml(html);
  const meta: Collected = { authors: [] };
  collect(hast, meta);

  const found = new Set<string>();
  const unsafe = new Set<string>();
  neutralise(hast, found, unsafe);
  const ids: Array<Range & { id: string }> = [];
  collectIds(hast, ids);

  const warnings: Warning[] = [];
  if (found.has("script")) {
    warnings.push({
      code: "script_removed",
      message: "Scripts, styles and embedded content were removed.",
    });
  }
  if (found.has("hidden")) {
    warnings.push({ code: "hidden_text_removed", message: "Hidden elements were removed." });
  }
  for (const url of unsafe) {
    warnings.push({
      code: "unsafe_url_removed",
      message: `Dropped the URL "${url.slice(0, 40)}".`,
    });
  }

  const tree = toMdast(hast) as Root;
  anchorSections(tree, book);
  for (const block of tree.children as RootContent[]) {
    const at = block.position;
    if (at?.start.offset === undefined || at.end.offset === undefined) continue;
    for (const el of ids) {
      if (el.start < at.end.offset && el.end > at.start.offset) {
        anchorBlock(block, book.add({ fragment: el.id }));
      }
    }
  }

  const result: ReturnType<typeof htmlToMdast> = { tree, warnings };
  const title = meta.title ?? firstHeading(tree);
  if (title) result.title = title;
  if (meta.language) result.language = meta.language;
  if (meta.authors.length > 0) result.authors = meta.authors;
  if (meta.created) result.created = meta.created;
  if (meta.modified) result.modified = meta.modified;
  return result;
}

export const htmlConverter: Converter = {
  id: "html",
  revision: "1",
  accepts: [htmlMediaType],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  async available() {
    return true;
  },
  async estimate(input: ConverterInput): Promise<Estimate> {
    const bytes = input.bytes.byteLength;
    return {
      mediaType: htmlMediaType,
      bytes,
      pages: Math.max(1, Math.ceil(bytes / 3000)),
      pagesExact: false,
    };
  },
  async convert(input: ConverterInput): Promise<ConverterResult> {
    const book = new AnchorBook();
    try {
      const text = decodeText(input.bytes, input.hints.encoding);
      const out = htmlToMdast(text, book);
      const metadata: NonNullable<ConverterResult["metadata"]> = {};
      if (out.title) metadata.title = out.title;
      if (out.authors) metadata.authors = out.authors;
      if (out.language) metadata.language = out.language;
      if (out.created) metadata.created = out.created;
      if (out.modified) metadata.modified = out.modified;
      return {
        tree: out.tree,
        metadata,
        anchors: book.list(),
        warnings: out.warnings,
        assets: [],
      };
    } catch (cause) {
      throw new ConvertError(
        "convert_failed",
        "The HTML could not be converted.",
        { converter: "html" },
        { cause },
      );
    }
  },
};
