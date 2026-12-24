import { createHash } from "node:crypto";
import type {
  Code,
  Heading,
  List,
  ListItem,
  Paragraph,
  PhrasingContent,
  Root,
  RootContent,
  Table,
  TableCell,
  TableRow,
} from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "../math-syntax.ts";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { ConverterResult } from "../converter.ts";
import type { Asset, DocumentMetadata, Warning } from "../document.ts";
import type {
  LayoutBlock,
  LayoutCell,
  LiteParsePage,
  LiteParseResult,
  Rect,
} from "../liteparse-types.ts";
import { parseInline } from "./liteparse-inline.ts";
import { bottom, raiseNumbers, readColumnsDown, right } from "./liteparse-layout.ts";
import { joinTableLines } from "./ocr-tables.ts";

const round = (n: number): number => Math.round(n * 100) / 100;

const boxOf = (r: Rect): [number, number, number, number] => [
  round(r.x),
  round(r.y),
  round(r.x + r.width),
  round(r.y + r.height),
];

const parseMarkdown = (markdown: string): RootContent[] =>
  fromMarkdown(markdown, {
    extensions: [gfm(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  }).children;

/** OCR below this mean confidence is mostly wrong characters: a sideways page, another script. */
export const MIN_OCR_CONFIDENCE = 0.75;

/**
 * The OCR text on a page: its length, its mean confidence weighted by length, and whether its
 * words mostly run up or down the page; undefined without any.
 */
export function ocrQuality(
  page: LiteParsePage,
): { chars: number; confidence: number; sideways: boolean } | undefined {
  let chars = 0;
  let sum = 0;
  let upright = 0;
  let sideways = 0;
  for (const item of page.textItems ?? []) {
    if (item.confidence === undefined) continue;
    chars += item.text.length;
    sum += item.confidence * item.text.length;
    // A box around three letters or more is wider than high, unless the word is on its side.
    if (item.text.length < 3 || item.width === undefined || item.height === undefined) continue;
    if (item.height > item.width) sideways += item.text.length;
    else upright += item.text.length;
  }
  return chars === 0 ? undefined : { chars, confidence: sum / chars, sideways: sideways > upright };
}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const cell = (text: string, bbox: Rect | undefined, links: PageLink[]): TableCell => ({
  type: "tableCell",
  children: linked(parseInline(text, { cell: true }), bbox, links),
});

const toTable = (grid: string[][], bbox?: Rect, links: PageLink[] = []): Table => {
  const width = Math.max(1, ...grid.map((r) => r.length));
  const rows: TableRow[] = grid.map((r) => ({
    type: "tableRow",
    children: Array.from({ length: width }, (_, i) => cell(r[i] ?? "", bbox, links)),
  }));
  return { type: "table", align: Array.from({ length: width }, () => null), children: rows };
};

const MAX_SPAN = 64;

/** Expands column and row spans into a rectangular grid; covered positions stay empty. */
function expandSpans(rows: LayoutCell[][]): string[][] {
  const grid: string[][] = [];
  const taken = new Set<string>();
  rows.forEach((row, r) => {
    grid[r] ??= [];
    let c = 0;
    for (const item of row) {
      while (taken.has(`${r},${c}`)) c++;
      // Spans come from the input: never past the table's rows or a sane width.
      const colspan = Math.min(MAX_SPAN, Math.max(1, Math.trunc(item.colspan ?? 1)));
      const rowspan = Math.min(rows.length - r, Math.max(1, Math.trunc(item.rowspan ?? 1)));
      for (let dr = 0; dr < rowspan; dr++) {
        for (let dc = 0; dc < colspan; dc++) {
          taken.add(`${r + dr},${c + dc}`);
          (grid[r + dr] ??= [])[c + dc] = dr === 0 && dc === 0 ? item.text : "";
        }
      }
      c += colspan;
    }
  });
  return grid.map((r) => Array.from(r, (v) => v ?? ""));
}

interface PageLink {
  text: string;
  url: string;
  rect: Rect;
}

/** Web and mail links on a page with the words they cover, in reading order. */
function linksOn(page: LiteParsePage): PageLink[] {
  const targets = (page.annotations ?? []).filter(
    (a) => a.subtype === "link" && /^(?:https?|mailto):/i.test(a.uri ?? ""),
  );
  if (targets.length === 0) return [];
  const words = (page.textItems ?? []).flatMap((item) => item.words ?? []);
  return targets
    .flatMap((a) =>
      (a.quadpointRects?.length ? a.quadpointRects : a.rect ? [a.rect] : []).map((rect) => ({
        rect,
        url: a.uri as string,
      })),
    )
    .map(({ rect, url }) => {
      const covered = words.filter((w) => {
        const x = w.x + w.width / 2;
        const y = w.y + w.height / 2;
        return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
      });
      return { rect, url, text: covered.map((w) => w.text).join(" ") };
    })
    .filter((l) => l.text.trim() !== "")
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
}

/** Makes the first text that reads as `link` a link; leaves the nodes alone when none does. */
function applyLink(nodes: PhrasingContent[], link: PageLink): boolean {
  for (const [i, node] of nodes.entries()) {
    if (node.type === "text") {
      const at = node.value.indexOf(link.text);
      if (at < 0) continue;
      const text = (value: string): PhrasingContent[] => (value ? [{ type: "text", value }] : []);
      nodes.splice(
        i,
        1,
        ...text(node.value.slice(0, at)),
        { type: "link", url: link.url, children: text(link.text) },
        ...text(node.value.slice(at + link.text.length)),
      );
      return true;
    }
    if ((node.type === "emphasis" || node.type === "strong") && applyLink(node.children, link)) {
      return true;
    }
  }
  return false;
}

/** Adds the links that lie over `bbox` to its content; each link is used once. */
function linked<T extends PhrasingContent[]>(
  nodes: T,
  bbox: Rect | undefined,
  links: PageLink[],
): T {
  if (!bbox) return nodes;
  for (let i = 0; i < links.length; ) {
    const { rect } = links[i] as PageLink;
    const y = rect.y + rect.height / 2;
    const x = rect.x + rect.width / 2;
    const over =
      x >= bbox.x - 2 && x <= right(bbox) + 2 && y >= bbox.y - 2 && y <= bottom(bbox) + 2;
    if (over && applyLink(nodes, links[i] as PageLink)) links.splice(i, 1);
    else i++;
  }
  return nodes;
}

/** A bullet drawn with a symbol font: LibreOffice and Word use characters of the private range. */
const symbolBullet = /^\s*([\uf000-\uf0ff])\s*/;

/** The items of a paragraph that is a run of symbol bullets; undefined for any other text. */
function symbolItems(text: string): string[] | undefined {
  const bullet = symbolBullet.exec(text)?.[1];
  if (bullet === undefined) return undefined;
  return text
    .split(bullet)
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

function paragraphOf(block: LayoutBlock, links: PageLink[]): Paragraph {
  let children: PhrasingContent[] = linked(parseInline(block.text ?? ""), block.bbox, links);
  if (block.italic) children = [{ type: "emphasis", children }];
  if (block.bold) children = [{ type: "strong", children }];
  return { type: "paragraph", children };
}

interface Item {
  block: LayoutBlock;
  id: string;
}

const levelOf = (item: Item): number => Math.max(1, Math.trunc(item.block.level ?? 1));

/** The number a list item is printed with; undefined for `iv.`, `b)`, `1.2` and bullets. */
const numberOf = (item: Item): number | undefined => {
  const digits = /^\s*\(?(\d{1,9})[.)]*\s*$/.exec(item.block.marker ?? "")?.[1];
  return digits === undefined ? undefined : Number(digits);
};

/** Builds the list that starts at `items[from]` at nesting `base`; returns it with the next index. */
function buildList(items: Item[], from: number, base: number, links: PageLink[]): [List, number] {
  const first = items[from] as Item;
  const ordered = first.block.ordered === true;
  const lead = ordered ? /^\s*(\d+)/.exec(first.block.marker ?? "") : null;
  const list: List = {
    type: "list",
    ordered,
    start: ordered ? (lead ? Number(lead[1]) : 1) : null,
    spread: false,
    children: [],
  };
  let i = from;
  while (i < items.length) {
    const item = items[i] as Item;
    const level = levelOf(item);
    if (level < base) break;
    if (list.children.length > 0 && level > base) {
      const [sub, next] = buildList(items, i, base + 1, links);
      (list.children.at(-1) as ListItem).children.push(sub);
      i = next;
      continue;
    }
    if (base === 1 && list.children.length > 0 && (item.block.ordered === true) !== ordered) break;
    // Markdown counts on from the first number, so a printed number that skips starts a new list.
    const number = ordered && list.children.length > 0 ? numberOf(item) : undefined;
    if (number !== undefined && number !== (list.start ?? 1) + list.children.length) break;
    list.children.push(
      anchorBlock(
        {
          type: "listItem",
          spread: false,
          children: [paragraphOf(item.block, links)],
        } satisfies ListItem,
        item.id,
      ),
    );
    i++;
  }
  return [list, i];
}

interface Word extends Rect {
  text: string;
}

/** The words in lines from the top, each from left to right, as Markdown text. */
function readLines(words: Word[]): string {
  const lines: { words: Word[]; top: number; bottom: number }[] = [];
  for (const word of words.toSorted((a, b) => a.y - b.y)) {
    const middle = word.y + word.height / 2;
    const line = lines.find((l) => middle > l.top && middle < l.bottom);
    if (line) line.words.push(word);
    else lines.push({ words: [word], top: word.y, bottom: bottom(word) });
  }
  return lines
    .flatMap((l) => l.words.sort((a, b) => a.x - b.x))
    .map((w) => w.text.trim().replace(/[\\*_$<]/g, "\\$&"))
    .join(" ");
}

/** The words of a paragraph that OCR read whole; undefined for a block with any other text in it. */
function ocrWords(block: LayoutBlock, page: LiteParsePage): Word[] | undefined {
  if (block.kind !== "paragraph" || !block.bbox) return undefined;
  const words: Word[] = [];
  for (const i of block.textItemIndices ?? []) {
    const { text, x, y, width, height, confidence } = page.textItems?.[i] ?? { text: "" };
    if (text.trim() === "") continue;
    if (confidence === undefined || x === undefined || y === undefined || !width || !height) {
      return undefined;
    }
    words.push({ text, x, y, width, height });
  }
  return words.length > 0 ? words : undefined;
}

/**
 * A paragraph of one scanned line with its words from left to right. LiteParse can put low words, such
 * as "a", after the others when a raised figure makes the line uneven. Only the order may change.
 */
function orderLine(block: LayoutBlock, words: Word[], lineHeight: number): LayoutBlock {
  const middles = words.map((w) => w.y + w.height / 2);
  if (Math.max(...middles) - Math.min(...middles) > lineHeight / 2) return block;
  const text = readLines(words);
  const sorted = (s: string) => s.split(/\s+/).sort().join(" ");
  return sorted(text) === sorted(block.text ?? "") ? { ...block, text } : block;
}

/**
 * The blocks of a page, with paragraphs put back together that OCR's uneven word gaps made
 * LiteParse take for columns. Two paragraphs side by side are one when the gap between them is
 * less than a line is high; the gutter between real columns is wider. A page can hold both text of
 * its own and pictures read by OCR: only paragraphs that OCR read are joined, from their own words.
 */
function joinSplitLines(page: LiteParsePage): LayoutBlock[] {
  const blocks = page.blocks ?? [];
  const read = blocks.map((b) => ocrWords(b, page));
  const heights = read
    .flatMap((words) => words ?? [])
    .map((w) => w.height)
    .sort((a, b) => a - b);
  if (heights.length === 0) return blocks;
  const lineHeight = heights[Math.floor(heights.length / 2)] as number;
  const split = (a: Rect, b: Rect): boolean => {
    const gap = Math.max(a.x, b.x) - Math.min(right(a), right(b));
    const shared = Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y);
    // A word without tall letters, such as "on", is lower than its line.
    return gap < lineHeight && shared > Math.min(lineHeight, a.height, b.height) / 2;
  };

  const out: { block: LayoutBlock; words: Word[] | undefined }[] = [];
  for (const [i, block] of blocks.entries()) {
    const words = read[i];
    const before = words
      ? out.find((o) => o.words && split(o.block.bbox as Rect, block.bbox as Rect))
      : undefined;
    if (!words || !before) {
      out.push({ block, words });
      continue;
    }
    const a = before.block.bbox as Rect;
    const b = block.bbox as Rect;
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    before.words = [...(before.words as Word[]), ...words];
    before.block = {
      kind: "paragraph",
      text: readLines(before.words),
      bbox: {
        x,
        y,
        width: Math.max(right(a), right(b)) - x,
        height: Math.max(bottom(a), bottom(b)) - y,
      },
      textItemIndices: [...(before.block.textItemIndices ?? []), ...(block.textItemIndices ?? [])],
    };
  }
  return out.map((o) => (o.words ? orderLine(o.block, o.words, lineHeight) : o.block));
}

const wordsOf = (text: string): string[] =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** The text in a node; a space parts blocks and cells, never the pieces of one word. */
const textIn = (node: RootContent): string => {
  // The tags in inline text, such as `<sup>`, are not words of the page.
  if (node.type === "html") return "";
  if ("value" in node) return node.value;
  if (node.type === "list" && node.ordered) {
    return node.children.map((item, i) => `${(node.start ?? 1) + i} ${textIn(item)}`).join(" ");
  }
  if (!("children" in node)) return "";
  const apart = ["list", "listItem", "table", "tableRow", "blockquote"].includes(node.type);
  return (node.children as RootContent[]).map(textIn).join(apart ? " " : "");
};

/** Words looked up inside others on one page, so that a hostile page cannot take minutes. */
const MAX_LOOKUPS = 2_000;

/** How many different words LiteParse read on a page and are in none of the page's nodes. */
function missingWords(page: LiteParsePage, nodes: RootContent[]): number {
  const written = wordsOf(nodes.map(textIn).join(" "));
  const whole = new Set(written);
  // A word can be cut at the end of a line on the page and be whole in the text, or the reverse.
  const run = written.join("");
  // Markdown numbers its own lists, so a marker such as `iv.` is not kept.
  const markers = new Set((page.blocks ?? []).flatMap((b) => wordsOf(b.marker ?? "")));
  const read = new Set((page.textItems ?? []).flatMap((item) => wordsOf(item.text)));
  return [...read]
    .filter((word) => !whole.has(word) && !markers.has(word))
    .slice(0, MAX_LOOKUPS)
    .filter((word) => !run.includes(word)).length;
}

/** Maps a LiteParse result to a converter result; pure and deterministic. */
export function mapLiteParse(
  result: LiteParseResult,
  options: { needsOcr?: ReadonlySet<number>; ocrRan?: boolean; keepAssets?: boolean } = {},
): ConverterResult {
  const book = new AnchorBook();
  const tree: Root = { type: "root", children: [] };
  const warnings: Warning[] = [];
  const assets: Asset[] = [];
  const assetBytes = options.keepAssets ? new Map<string, Uint8Array>() : undefined;

  const locate = (page: number, bbox: Rect | undefined): string =>
    book.add(bbox ? { page, bbox: boxOf(bbox) } : { page });

  for (const page of result.pages) {
    const pageNum = page.pageNum;
    if (!Array.isArray(page.blocks)) {
      if (page.markdown?.trim()) {
        const id = book.add({ page: pageNum });
        for (const node of parseMarkdown(page.markdown)) tree.children.push(anchorBlock(node, id));
      }
      continue;
    }
    const blocks = readColumnsDown(joinTableLines(joinSplitLines(page), page), page).map((b) =>
      raiseNumbers(b, page),
    );
    const links = linksOn(page);
    const first = tree.children.length;
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i] as LayoutBlock;
      const id = () => locate(pageNum, block.bbox);
      const text = block.text ?? "";
      switch (block.kind) {
        case "heading": {
          if (text.trim() === "") break;
          const depth = Math.min(6, Math.max(1, Math.trunc(block.level ?? 1))) as Heading["depth"];
          tree.children.push(
            anchorBlock(
              { type: "heading", depth, children: linked(parseInline(text), block.bbox, links) },
              id(),
            ),
          );
          break;
        }
        case "list_item": {
          const run: Item[] = [];
          for (; i < blocks.length && (blocks[i] as LayoutBlock).kind === "list_item"; i++) {
            const b = blocks[i] as LayoutBlock;
            run.push({ block: b, id: locate(pageNum, b.bbox) });
          }
          i--;
          for (let at = 0; at < run.length; ) {
            const [list, next] = buildList(run, at, 1, links);
            tree.children.push(anchorBlock(list, ...run.slice(at, next).map((item) => item.id)));
            at = next;
          }
          break;
        }
        case "code":
        case "grid_fallback": {
          const code: Code = {
            type: "code",
            ...(block.kind === "code" && block.lang ? { lang: block.lang } : {}),
            value: (block.lines ?? []).join("\n"),
          };
          tree.children.push(anchorBlock(code, id()));
          break;
        }
        case "table": {
          const rows = (block.rows ?? []).map((r) => r.map((c) => c.text));
          const grid = block.header ? [block.header.map((c) => c.text), ...rows] : rows;
          if (grid.length > 0)
            tree.children.push(anchorBlock(toTable(grid, block.bbox, links), id()));
          break;
        }
        case "merged_table": {
          const grid = expandSpans(block.rows ?? []);
          if (grid.length > 0)
            tree.children.push(anchorBlock(toTable(grid, block.bbox, links), id()));
          break;
        }
        case "rule":
          tree.children.push(anchorBlock({ type: "thematicBreak" }, id()));
          break;
        case "figure":
          break;
        default: {
          const items = symbolItems(text);
          if (items) {
            const children = items.map(
              (item): ListItem => ({
                type: "listItem",
                spread: false,
                children: [paragraphOf({ ...block, text: item }, links)],
              }),
            );
            tree.children.push(
              anchorBlock({ type: "list", ordered: false, spread: false, children }, id()),
            );
            break;
          }
          // "paragraph" and kinds this mapping does not know
          if (text.trim() !== "") tree.children.push(anchorBlock(paragraphOf(block, links), id()));
        }
      }
    }
    const missing = missingWords(page, tree.children.slice(first));
    if (missing > 0) {
      warnings.push({
        code: "text_missing",
        message: `page ${pageNum} holds ${missing} or more words missing from the text`,
        anchor: book.add({ page: pageNum }),
      });
    }
  }

  const blank = new Set(
    result.pages.filter((p) => (p.text ?? "").trim() === "").map((p) => p.pageNum),
  );
  const present = new Set(result.pages.map((p) => p.pageNum));
  for (const n of [...(options.needsOcr ?? [])].sort((a, b) => a - b)) {
    if (blank.has(n) || !present.has(n)) {
      const read = options.ocrRan && present.has(n);
      warnings.push({
        code: read ? "no_text_found" : "needs_ocr",
        message: read
          ? `page ${n} has no text layer, and OCR found no text on it`
          : `page ${n} has no text layer; its text needs OCR`,
        anchor: book.add({ page: n }),
      });
    }
  }
  for (const page of result.pages) {
    const quality = ocrQuality(page);
    if (quality && quality.confidence < MIN_OCR_CONFIDENCE) {
      warnings.push({
        code: "ocr_low_confidence",
        message: `page ${page.pageNum} was read by OCR with a mean confidence of ${quality.confidence.toFixed(2)}; its text is likely wrong`,
        anchor: book.add({ page: page.pageNum }),
      });
    }
  }
  for (const { pageNum, message } of result.pageErrors ?? []) {
    warnings.push({
      code: "page_failed",
      message: `page ${pageNum} could not be read: ${message}`,
      anchor: book.add({ page: pageNum }),
    });
  }

  for (const shot of result.screenshots ?? []) {
    const bytes = shot.imageBuffer;
    if (!bytes) continue;
    const digest = sha256(bytes);
    assetBytes?.set(digest, bytes);
    assets.push({
      id: `page${shot.pageNum}`,
      name: `page-${shot.pageNum}.png`,
      mediaType: "image/png",
      byteLength: bytes.byteLength,
      sha256: digest,
      anchor: book.add({ page: shot.pageNum }),
    });
  }
  let k = 0;
  for (const image of result.images ?? []) {
    if (image.duplicateOf) continue;
    k++;
    const bytes = Uint8Array.from(image.bytes);
    const digest = sha256(bytes);
    assetBytes?.set(digest, bytes);
    const format = image.format.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
    assets.push({
      id: `image${k}`,
      name: `page-${image.page}-${image.id.replace(/[^A-Za-z0-9_-]/g, "_")}.${format}`,
      mediaType:
        format === "png"
          ? "image/png"
          : format === "jpg" || format === "jpeg"
            ? "image/jpeg"
            : `image/${format}`,
      byteLength: bytes.byteLength,
      sha256: digest,
      anchor: locate(image.page, image.bbox),
    });
  }

  const properties: Record<string, string> = {};
  for (const key of ["creator", "producer"] as const) {
    if (result[key]) properties[key] = result[key];
  }
  const metadata: Omit<DocumentMetadata, "mediaType"> = {
    ...(result.totalPages >= 1 ? { pageCount: result.totalPages } : {}),
    ...(Object.keys(properties).length > 0 ? { properties } : {}),
  };
  return {
    tree,
    metadata,
    anchors: book.list(),
    warnings,
    assets,
    ...(assetBytes ? { assetBytes } : {}),
  };
}
