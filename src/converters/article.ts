import { createRequire } from "node:module";
import type { Element, Root as HastRoot, RootContent } from "hast";
import { fromHtml } from "hast-util-from-html";
import { AnchorBook } from "../anchors.ts";
import type { Converter, ConverterResult } from "../converter.ts";
import { ConvertError } from "../errors.ts";
import { decodeHtml } from "../text.ts";
import { baseOf, htmlConverter, htmlToMdast, pageMetadata, rawText, toRfc3339 } from "./html.ts";

interface Article {
  title?: string | null;
  byline?: string | null;
  siteName?: string | null;
  publishedTime?: string | null;
  /** The article's HTML. */
  content?: string | null;
  textContent?: string | null;
}
type ReadabilityClass = new (
  document: object,
  options: { keepClasses: boolean },
) => { parse(): Article | null };
/** The small DOM that Readability ships; it reads only markup in which every tag is closed and every value quoted. */
type DomParserClass = new () => { parse(html: string): object };

const escape = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const voidTags = new Set(
  "area base br col command embed hr img input link meta param source wbr".split(" "),
);
const attributeNames: Record<string, string> = {
  className: "class",
  colSpan: "colspan",
  dateTime: "datetime",
  itemProp: "itemprop",
  itemScope: "itemscope",
  itemType: "itemtype",
  rowSpan: "rowspan",
  srcSet: "srcset",
};

function attribute(name: string, value: Element["properties"][string]): string {
  if (value === undefined || value === null || value === false || !/^[\w-]+$/.test(name)) return "";
  const written =
    attributeNames[name] ??
    (/^(?:aria|data)[A-Z]/.test(name)
      ? name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
      : name);
  const text = value === true ? "" : Array.isArray(value) ? value.join(" ") : String(value);
  return ` ${written}="${escape(text)}"`;
}

/** Tags with nothing to read; of the scripts, only the page's description of itself stays. */
const isDropped = ({ tagName, properties }: Element): boolean =>
  /^(?:style|template|svg|iframe|object)$/.test(tagName) ||
  (tagName === "script" && properties.type !== "application/ld+json");

/** `node` as markup that Readability's DOM reads. */
function strict(node: HastRoot | RootContent): string {
  if (node.type === "text") return escape(node.value);
  if (node.type === "root") return node.children.map(strict).join("");
  if (node.type !== "element" || isDropped(node)) return "";
  const { tagName, properties, children } = node;
  const attributes = Object.entries(properties).map(([name, value]) => attribute(name, value));
  const open = `<${tagName}${attributes.join("")}`;
  if (voidTags.has(tagName)) return `${open}/>`;
  return `${open}>${children.map(strict).join("")}</${tagName}>`;
}

const oneLine = (text: string | null | undefined): string =>
  (text ?? "").replace(/\s+/g, " ").trim();

function linkedText(node: HastRoot | RootContent, inLink = false): number {
  if (node.type === "text") return inLink ? oneLine(node.value).length : 0;
  if (!("children" in node)) return 0;
  const within = inLink || (node.type === "element" && node.tagName === "a");
  return (node.children as RootContent[]).reduce((sum, c) => sum + linkedText(c, within), 0);
}

/** The page's own main heading, when the title says the same: a title often names the site as well. */
function headingOf(node: HastRoot | RootContent, title: string): string | undefined {
  if (node.type === "element" && node.tagName === "h1") {
    const text = oneLine(rawText(node));
    if (text !== "" && title.includes(text)) return text;
  }
  if (!("children" in node)) return undefined;
  for (const child of node.children as RootContent[]) {
    const heading = headingOf(child, title);
    if (heading !== undefined) return heading;
  }
  return undefined;
}

/** The page's article, or undefined when it has none: too little text, or a list of links. */
function articleOf(page: HastRoot): (Article & { content: string }) | undefined {
  const require = createRequire(import.meta.url);
  const { Readability } = require("@mozilla/readability") as { Readability: ReadabilityClass };
  const DomParser = require("@mozilla/readability/JSDOMParser.js") as DomParserClass;
  // Classes hold the language of a code block.
  const document = new DomParser().parse(strict(page));
  const found = new Readability(document, { keepClasses: true }).parse();
  const length = oneLine(found?.textContent).length;
  if (!found?.content || length < 140) return undefined;
  if (linkedText(fromHtml(found.content, { fragment: true })) * 2 > length) return undefined;
  return { ...found, content: found.content.replace('id="readability-page-1"', "") };
}

/** The main text of a web page, without its menus, adverts and footers. It runs only when named. */
export const articleConverter: Converter = {
  ...htmlConverter,
  id: "article",
  revision: "1",
  async convert({ bytes, hints }): Promise<ConverterResult> {
    try {
      const html = decodeHtml(bytes, hints.encoding);
      const page = fromHtml(html);
      const article = articleOf(page);
      const book = new AnchorBook();
      if (!article) {
        const { tree, metadata, warnings } = htmlToMdast(html, book, hints.url);
        warnings.push({
          code: "no_article",
          message: "The page has no clear article, so all of it was converted.",
        });
        return { tree, metadata, anchors: book.list(), warnings, assets: [] };
      }
      const title = oneLine(article.title);
      const heading = headingOf(page, title) ?? title;
      const { tree, warnings } = htmlToMdast(
        `<h1>${escape(heading)}</h1>${article.content}`,
        book,
        baseOf(page, hints.url),
      );
      const author = oneLine(article.byline).replace(/^by:?\s+/i, "");
      const site = oneLine(article.siteName);
      const created = toRfc3339(oneLine(article.publishedTime));
      return {
        tree,
        metadata: {
          ...(author === "" ? {} : { authors: [author] }),
          ...(created === undefined ? {} : { created }),
          ...pageMetadata(page),
          ...(title === "" ? {} : { title }),
          ...(site === "" ? {} : { properties: { site } }),
        },
        anchors: book.list(),
        warnings,
        assets: [],
      };
    } catch (cause) {
      throw new ConvertError(
        "convert_failed",
        "The HTML could not be converted.",
        { converter: "article" },
        { cause },
      );
    }
  },
};
