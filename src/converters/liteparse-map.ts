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
import { math } from "micromark-extension-math";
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

const cell = (text: string): TableCell => ({
  type: "tableCell",
  children: parseInline(text, { cell: true }),
});

const toTable = (grid: string[][]): Table => {
  const width = Math.max(1, ...grid.map((r) => r.length));
  const rows: TableRow[] = grid.map((r) => ({
    type: "tableRow",
    children: Array.from({ length: width }, (_, i) => cell(r[i] ?? "")),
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

function paragraphOf(block: LayoutBlock): Paragraph {
  let children: PhrasingContent[] = parseInline(block.text ?? "");
  if (block.italic) children = [{ type: "emphasis", children }];
  if (block.bold) children = [{ type: "strong", children }];
  return { type: "paragraph", children };
}

interface Item {
  block: LayoutBlock;
  id: string;
}

const levelOf = (item: Item): number => Math.max(1, Math.trunc(item.block.level ?? 1));

/** Builds the list that starts at `items[from]` at nesting `base`; returns it with the next index. */
function buildList(items: Item[], from: number, base: number): [List, number] {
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
      const [sub, next] = buildList(items, i, base + 1);
      (list.children.at(-1) as ListItem).children.push(sub);
      i = next;
      continue;
    }
    if (base === 1 && list.children.length > 0 && (item.block.ordered === true) !== ordered) break;
    list.children.push(
      anchorBlock(
        { type: "listItem", spread: false, children: [paragraphOf(item.block)] } satisfies ListItem,
        item.id,
      ),
    );
    i++;
  }
  return [list, i];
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
    const blocks = page.blocks;
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i] as LayoutBlock;
      const id = () => locate(pageNum, block.bbox);
      const text = block.text ?? "";
      switch (block.kind) {
        case "heading": {
          if (text.trim() === "") break;
          const depth = Math.min(6, Math.max(1, Math.trunc(block.level ?? 1))) as Heading["depth"];
          tree.children.push(
            anchorBlock({ type: "heading", depth, children: parseInline(text) }, id()),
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
            const [list, next] = buildList(run, at, 1);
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
          if (grid.length > 0) tree.children.push(anchorBlock(toTable(grid), id()));
          break;
        }
        case "merged_table": {
          const grid = expandSpans(block.rows ?? []);
          if (grid.length > 0) tree.children.push(anchorBlock(toTable(grid), id()));
          break;
        }
        case "rule":
          tree.children.push(anchorBlock({ type: "thematicBreak" }, id()));
          break;
        case "figure":
          break;
        default:
          // "paragraph" and kinds this mapping does not know
          if (text.trim() !== "") tree.children.push(anchorBlock(paragraphOf(block), id()));
      }
    }
  }

  const blank = new Set(
    result.pages.filter((p) => (p.text ?? "").trim() === "").map((p) => p.pageNum),
  );
  const present = new Set(result.pages.map((p) => p.pageNum));
  for (const n of [...(options.needsOcr ?? [])].sort((a, b) => a - b)) {
    if (blank.has(n) || !present.has(n)) {
      warnings.push({
        code: "needs_ocr",
        message:
          options.ocrRan && present.has(n)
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
    assetBytes?.set(digest, Uint8Array.from(bytes));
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
