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
import type { DocumentMetadata, Warning } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { decodeReferences } from "../captions.ts";
import { textOf } from "../plain.ts";
import { decodeHtml } from "../text.ts";
import { ShownReader } from "./shown.ts";
import { unsafeUrl, unsafeUrlWarning } from "../urls.ts";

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
  if (node.type === "html") return "";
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
      const text = plainText(block).replace(/\s+/g, " ").trim();
      // A heading with no text ends the sections below it and names none.
      if (text !== "") path.push({ depth: block.depth, text });
      current = path.length > 0 ? path.map((p) => p.text).join(" > ") : undefined;
    }
    if (current !== undefined) anchorBlock(block, book.add({ section: current }));
  }
}

export const removedTags = new Set([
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
export const scriptTags = new Set([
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

export function isHidden(el: Element): boolean {
  const p = el.properties;
  if (p.hidden !== undefined && p.hidden !== false) return true;
  return typeof p.style === "string" && hiddenStyle.test(p.style);
}

interface Collected {
  title?: string;
  language?: string;
  authors: string[];
  created?: string;
  modified?: string;
}

export const rawText = (node: ElementContent | HastRootContent): string =>
  node.type === "text"
    ? node.value
    : node.type === "element"
      ? node.children.map(rawText).join("")
      : "";

function collect(node: HastRoot | Element, into: Collected): void {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    const p = child.properties;
    if (child.tagName === "html" && typeof p.lang === "string" && p.lang && !into.language) {
      into.language = p.lang;
    } else if (child.tagName === "title" && into.title === undefined) {
      const t = rawText(child).replace(/\s+/g, " ").trim();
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

type PageMetadata = Omit<DocumentMetadata, "mediaType">;

/** What a page says about itself in its `<head>` and on `<html>`. */
export function pageMetadata(page: HastRoot): PageMetadata {
  const into: Collected = { authors: [] };
  collect(page, into);
  return Object.fromEntries(
    Object.entries(into).filter(([, v]) => (Array.isArray(v) ? v.length > 0 : v)),
  );
}

/** Address that relative ones on the page start from: its `<base>`, read against its own address. */
export function baseOf(page: HastRoot, url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  let base: string | undefined;
  has(page, (el) => {
    if (el.tagName !== "base" || typeof el.properties.href !== "string") return false;
    base = el.properties.href;
    return true;
  });
  return (URL.canParse(base ?? "", url) ? new URL(base ?? "", url) : URL.parse(url))?.href;
}

/** Writes the addresses of links and images in full. A link to a place on the page itself stays as it is. */
function resolveUrls(node: HastRoot | Element, base: string): void {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    const name = child.tagName === "a" ? "href" : child.tagName === "img" ? "src" : undefined;
    const value = name && child.properties[name];
    if (name && typeof value === "string" && !value.startsWith("#")) {
      child.properties[name] = URL.parse(value, base)?.href ?? value;
    }
    resolveUrls(child, base);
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

const isElement = (node: { type: string }): node is Element => node.type === "element";

const has = (node: HastRoot | Element, test: (el: Element) => boolean): boolean =>
  node.children.some((c) => isElement(c) && (test(c) || has(c, test)));

const tableParts = new Set(["table", "thead", "tbody", "tfoot", "tr", "td", "th"]);
export const cellBlocks = new Set([
  ..."address article aside blockquote dd div dl dt figcaption figure footer form header".split(
    " ",
  ),
  ..."h1 h2 h3 h4 h5 h6 li main nav ol p pre section ul".split(" "),
]);

/** Rows of a table, without those of the tables inside it. */
const rowsOf = (table: Element): Element[] =>
  table.children
    .filter(isElement)
    .flatMap((c) => (c.tagName === "tr" ? [c] : c.tagName === "table" ? [] : rowsOf(c)));

/** A table that places content on the page: marked so, around another table, or never two cells wide. */
function isLayout(table: Element): boolean {
  const role = String(table.properties.role ?? "").toLowerCase();
  if (role === "presentation" || role === "none") return true;
  if (has(table, (el) => el.tagName === "table")) return true;
  const cells = rowsOf(table).map((row) =>
    row.children.filter((c) => isElement(c) && (c.tagName === "td" || c.tagName === "th")),
  );
  return (
    cells.every((row) => row.length < 2) &&
    !has(table, (el) => el.tagName === "th") &&
    has(table, (el) => cellBlocks.has(el.tagName))
  );
}

const lineBreak = (): Element => ({ type: "element", tagName: "br", properties: {}, children: [] });

/** A cell's content on one line, as a Markdown table needs: blocks end in a break, list items keep a dash. */
function inlineCell(children: ElementContent[]): ElementContent[] {
  const out: ElementContent[] = [];
  const endLine = () => {
    const last = out.at(-1);
    if (last && !(isElement(last) && last.tagName === "br")) out.push(lineBreak());
  };
  for (const child of children) {
    if (child.type === "text") {
      const value = child.value.replace(/\s*[\r\n]\s*/g, " ");
      // Space between blocks is not text.
      if (value.trim() !== "" || (out.length > 0 && value !== "")) out.push({ ...child, value });
    } else if (isElement(child) && cellBlocks.has(child.tagName)) {
      const inner = inlineCell(child.children);
      if (inner.length === 0) continue;
      while (out.at(-1)?.type === "text" && (out.at(-1) as { value: string }).value.trim() === "") {
        out.pop();
      }
      endLine();
      if (child.tagName === "li") out.push({ type: "text", value: "- " });
      out.push(...inner);
      endLine();
    } else if (isElement(child)) {
      out.push({ ...child, children: inlineCell(child.children) });
    } else {
      out.push(child);
    }
  }
  const last = out.at(-1);
  if (last && isElement(last) && last.tagName === "br") out.pop();
  return out;
}

/**
 * Makes every table one that Markdown can hold: a layout table becomes the blocks in its cells,
 * and the blocks in a data table's cells become inline text. A caption goes above its table.
 */
function reshapeTables(node: HastRoot | Element): void {
  const children = node.children as ElementContent[];
  const out: ElementContent[] = [];
  for (const child of children) {
    if (!isElement(child)) {
      out.push(child);
      continue;
    }
    if (child.tagName !== "table") {
      reshapeTables(child);
      out.push(child);
      continue;
    }
    for (const c of child.children) {
      if (isElement(c) && c.tagName === "caption") {
        reshapeTables(c);
        out.push({ ...c, tagName: "div" });
      }
    }
    child.children = child.children.filter((c) => !(isElement(c) && c.tagName === "caption"));
    if (isLayout(child)) {
      const open = (el: Element): void => {
        el.tagName = "div";
        el.properties = el.properties.id === undefined ? {} : { id: el.properties.id };
        for (const c of el.children) {
          if (isElement(c) && c.tagName !== "table" && tableParts.has(c.tagName)) open(c);
        }
      };
      open(child);
      reshapeTables(child);
    } else {
      const [top, ...below] = rowsOf(child);
      const cells = top?.children.filter(isElement) ?? [];
      // Headers that run down the side name their rows; the first row is then no header.
      if (
        below.length > 0 &&
        cells.length > 1 &&
        cells.every((c, i) => (c.tagName === "th") === (i === 0))
      ) {
        (cells[0] as Element).tagName = "td";
      }
      for (const row of rowsOf(child)) {
        for (const c of row.children) if (isElement(c)) c.children = inlineCell(c.children);
      }
    }
    out.push(child);
  }
  node.children = out;
}

const hidesRule = /([^{}]+)\{([^{}]*)\}/g;
const simpleSelector = /^[a-z][\w-]*$|^[a-z]*(?:[.#][\w-]+)+$/i;

/**
 * True when a page style hides an element that is still in the tree. Such text is kept, because
 * the same rules hide the tabs, menus and folded sections that a script opens.
 */
function hiddenByStyle(tree: HastRoot, css: string): boolean {
  const selectors = new Set<string>();
  for (const [, list, body] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(hidesRule)) {
    if (!hiddenStyle.test(body as string)) continue;
    for (const s of (list as string).split(",")) {
      if (simpleSelector.test(s.trim())) selectors.add(s.trim());
    }
  }
  if (selectors.size === 0) return false;
  const rules = [...selectors].map((s) => ({
    tag: /^[a-z][\w-]*/i.exec(s)?.[0].toLowerCase(),
    parts: s.match(/[.#][\w-]+/g) ?? [],
  }));
  return has(tree, (el) => {
    const names = Array.isArray(el.properties.className) ? el.properties.className : [];
    return (
      rawText(el).trim() !== "" &&
      rules.some(
        ({ tag, parts }) =>
          (tag === undefined || tag === el.tagName) &&
          parts.every((p) =>
            p.startsWith("#") ? el.properties.id === p.slice(1) : names.includes(p.slice(1)),
          ),
      )
    );
  });
}

function styleText(node: HastRoot | Element): string {
  return (node.children as ElementContent[])
    .filter(isElement)
    .map((c) => (c.tagName === "style" ? rawText(c) : styleText(c)))
    .join("\n");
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

/** What `neutralise` took out, as warnings. */
export function removals(found: Set<string>, unsafe: Set<string>): Warning[] {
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
    warnings.push(unsafeUrlWarning(url));
  }
  return warnings;
}

/** Elements that show something or shape the page even when they are empty. */
const kept =
  /^(?:br|hr|img|svg|math|picture|video|audio|canvas|iframe|embed|object|input|select|textarea|button|option|optgroup|p|div|section|article|aside|main|header|footer|nav|address|blockquote|pre|figure|figcaption|h[1-6]|ul|ol|li|dl|dt|dd|table|caption|colgroup|col|thead|tbody|tfoot|tr|td|th|form|fieldset|legend|details|summary|html|head|body)$/;

/**
 * Removes what shows nothing: comments, and links, spans and the like with no text in them. The next step looks
 * past each of these for what follows it, so thousands in a row would take the square of their number.
 */
function prune(parent: HastRoot | Element): void {
  if (isElement(parent) && parent.tagName === "pre") return;
  const children: HastRoot["children"] = [];
  for (const child of parent.children) {
    if (child.type === "comment") continue;
    let node: HastRoot["children"][number] = child;
    if (isElement(child)) {
      prune(child);
      if (!kept.test(child.tagName)) {
        const [only] = child.children;
        if (!only) continue;
        if (child.children.length === 1 && only.type === "text" && only.value.trim() === "")
          node = only;
      }
    }
    const last = children.at(-1);
    const blank = node.type === "text" && node.value.trim() === "";
    if (blank && last?.type === "text" && last.value.trim() === "") continue;
    children.push(node);
  }
  parent.children = children as never;
}

/**
 * The Markdown blocks a piece of raw HTML shows, such as one written inside a Markdown file;
 * what is not shown or could run is removed as from an HTML page.
 */
export function htmlFragment(html: string): { children: RootContent[]; warnings: Warning[] } {
  const hast = fromHtml(html, { fragment: true });
  const found = new Set<string>();
  const unsafe = new Set<string>();
  neutralise(hast, found, unsafe);
  reshapeTables(hast);
  prune(hast);
  return {
    children: (toMdast(hast, { document: true }) as Root).children,
    warnings: removals(found, unsafe),
  };
}

/**
 * The plain text of a piece of HTML, as a browser shows it: scripts, styles and hidden parts left out, entities
 * decoded, and paragraphs, list items, table rows and line breaks on lines of their own. It never throws: HTML
 * nested too deep to read as a tree has its tags removed instead.
 */
export function htmlToText(html: string): string {
  try {
    return textOf({ type: "root", children: htmlFragment(html).children }).trim();
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    const shown = new ShownReader().read(html).filter((piece) => !piece.tag);
    const text = shown.map((piece) => piece.value).join(" ");
    return decodeReferences(text).replace(/\s+/g, " ").trim();
  }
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
  url?: string,
): { tree: Root; metadata: PageMetadata; warnings: Warning[] } {
  const hast = fromHtml(html);
  const metadata = pageMetadata(hast);
  const base = baseOf(hast, url);

  const found = new Set<string>();
  const unsafe = new Set<string>();
  const css = styleText(hast);
  neutralise(hast, found, unsafe);
  if (base !== undefined) resolveUrls(hast, base);
  const keptHidden = hiddenByStyle(hast, css);
  reshapeTables(hast);
  const ids: Array<Range & { id: string }> = [];
  collectIds(hast, ids);
  prune(hast);

  const warnings = removals(found, unsafe);
  if (keptHidden) {
    warnings.push({
      code: "hidden_text_kept",
      message: "Text that the page's style sheet hides was kept.",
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

  const title = metadata.title ?? firstHeading(tree);
  return { tree, metadata: { ...metadata, ...(title ? { title } : {}) }, warnings };
}

export const htmlConverter: Converter = {
  id: "html",
  revision: "6",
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
      const text = decodeHtml(input.bytes, input.hints.encoding);
      const { tree, metadata, warnings } = htmlToMdast(text, book, input.hints.url);
      return { tree, metadata, anchors: book.list(), warnings, assets: [] };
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
