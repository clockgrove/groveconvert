import type { Element } from "hast";
import { fromHtml } from "hast-util-from-html";
import { cellBlocks, isHidden, removedTags, scriptTags } from "./html.ts";

const voidTags = new Set(
  "area base br col embed frame hr img input link meta param source track wbr".split(" "),
);
/** Elements that hold text only: nothing but their own end tag is a tag in them. */
const rawTags = new Set(["script", "style", "textarea", "title", "iframe", "xmp"]);

/** The open elements whose end tag may be left out, by the start tag that then ends them. */
const endedBy: Record<string, readonly string[]> = {
  li: ["li"],
  dt: ["dt", "dd"],
  dd: ["dt", "dd"],
  td: ["td", "th"],
  th: ["td", "th"],
  tr: ["td", "th", "tr"],
  option: ["option"],
};

/** A tag, or the text between two of them. */
export interface Piece {
  tag: boolean;
  value: string;
}

/**
 * Reads HTML tag by tag and leaves out what a page does not show: hidden elements, scripts, embedded content and
 * comments. It needs no tree, so depth does not matter, and an element may open in one call and close in a later one.
 */
export class ShownReader {
  /** What was left out, as `neutralise` names it. */
  readonly found = new Set<string>();
  readonly #open: string[] = [];
  readonly #count = new Map<string, number>();
  /** How many elements were open when one that is not shown began. */
  #goneAt: number | undefined;

  /** Whether what comes next is inside an element that is not shown. */
  get gone(): boolean {
    return this.#goneAt !== undefined;
  }

  /** A block that is not HTML comes next, which ends an open paragraph. */
  block(): void {
    this.#endBefore("p");
  }

  read(html: string): Piece[] {
    const out: Piece[] = [];
    const keep = (tag: boolean, from: number, to: number) => {
      if (!this.gone && to > from) out.push({ tag, value: html.slice(from, to) });
    };
    let at = 0;
    while (at < html.length) {
      const inside = this.#open.at(-1) ?? "";
      const raw = rawTags.has(inside);
      const start = raw
        ? indexOf(html, new RegExp(`</${inside}(?=[\\s/>])`, "gi"), at)
        : nextTag(html, at);
      keep(false, at, start);
      if (start === html.length) break;
      if (html.startsWith("<!--", start)) {
        at = after(html, "-->", start + 4);
        continue;
      }
      const name = nameAt(html, start);
      if (name === undefined) {
        at = after(html, ">", start);
        continue;
      }
      at = tagEnd(html, start + 1);
      if (html[start + 1] === "/") {
        const before = this.gone;
        this.#close(name);
        if (!before) keep(true, start, at);
      } else {
        this.#endBefore(name);
        const gone = !this.gone && this.#notShown(name, html.slice(start, at));
        if (!voidTags.has(name)) {
          if (gone) this.#goneAt = this.#open.length;
          this.#open.push(name);
          this.#count.set(name, (this.#count.get(name) ?? 0) + 1);
        }
        if (!gone) keep(true, start, at);
      }
    }
    return out;
  }

  #notShown(name: string, tag: string): boolean {
    if (scriptTags.has(name)) this.found.add("script");
    if (removedTags.has(name)) return true;
    if (!/hidden|display|visibility|font-size|opacity|&/i.test(tag)) return false;
    // As a span, since a table cell on its own is no element.
    const [el] = fromHtml(tag.replace(/^<[^\s/>]+/, "<span"), { fragment: true }).children;
    if (el?.type !== "element" || !isHidden(el as Element)) return false;
    this.found.add("hidden");
    return true;
  }

  #pop(): void {
    const name = this.#open.pop() as string;
    this.#count.set(name, (this.#count.get(name) ?? 1) - 1);
    if (this.#open.length === this.#goneAt) this.#goneAt = undefined;
  }

  #close(name: string): void {
    if (!this.#count.get(name)) return;
    while (this.#open.at(-1) !== name) this.#pop();
    this.#pop();
  }

  #endBefore(name: string): void {
    const ended = Object.hasOwn(endedBy, name) ? (endedBy[name] as readonly string[]) : [];
    const block = cellBlocks.has(name) || name === "table" || name === "hr";
    for (;;) {
      const last = this.#open.at(-1);
      if (last === undefined || !(ended.includes(last) || (block && last === "p"))) return;
      this.#pop();
    }
  }
}

function indexOf(html: string, pattern: RegExp, from: number): number {
  pattern.lastIndex = from;
  return pattern.exec(html)?.index ?? html.length;
}

const nextTag = (html: string, from: number): number =>
  indexOf(html, /<(?:[a-z!?]|\/[a-z])/gi, from);

function after(html: string, mark: string, from: number): number {
  const at = html.indexOf(mark, from);
  return at < 0 ? html.length : at + mark.length;
}

function nameAt(html: string, start: number): string | undefined {
  const name = /<\/?([a-z][^\s/>]*)/iy;
  name.lastIndex = start;
  return name.exec(html)?.[1]?.toLowerCase();
}

/** Where the tag ends: after its `>`, which a quoted value may hold too. */
function tagEnd(html: string, from: number): number {
  const mark = /=\s*(["'])|>/g;
  mark.lastIndex = from;
  for (;;) {
    const m = mark.exec(html);
    if (!m) return html.length;
    if (!m[1]) return mark.lastIndex;
    mark.lastIndex = after(html, m[1], mark.lastIndex);
  }
}
