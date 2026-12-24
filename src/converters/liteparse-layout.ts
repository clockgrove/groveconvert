import type { LayoutBlock, LiteParsePage, Rect } from "../liteparse-types.ts";

export const bottom = (r: Rect): number => r.y + r.height;
export const right = (r: Rect): number => r.x + r.width;

/** True when `word` is smaller than `base`, touches its right edge and stands above its baseline. */
function raised(word: Rect, base: Rect): boolean {
  return (
    Math.abs(word.x - right(base)) < base.height * 0.1 &&
    word.height < base.height * 0.95 &&
    bottom(word) < bottom(base) - base.height * 0.2 &&
    bottom(word) > base.y
  );
}

/** Where the second word of each pair of neighbours in `list` stands, by the pair. */
function pairsIn(list: string[]): Map<string, number[]> {
  const pairs = new Map<string, number[]>();
  for (let i = 1; i < list.length; i++) {
    const pair = `${list[i - 1]} ${list[i]}`;
    const places = pairs.get(pair);
    if (places) places.push(i);
    else pairs.set(pair, [i]);
  }
  return pairs;
}

/**
 * Puts back the superscripts LiteParse lost where it cut a line at a raised number: it joins the two
 * parts with a space, so that 10⁶ reads as `10 6`. The boxes of the words tell them from two numbers.
 */
export function raiseNumbers(block: LayoutBlock, page: LiteParsePage): LayoutBlock {
  if (block.text === undefined) return block;
  const words: ({ text: string } & Rect)[] = [];
  const cuts = new Set<number>();
  for (const i of block.textItemIndices ?? []) {
    const item = page.textItems?.[i];
    // OCR's boxes follow the ink of each word, so they do not show the baseline.
    if (!item || item.confidence !== undefined) return block;
    const [first] = item.words ?? [];
    const before = words.at(-1);
    if (
      first &&
      before &&
      /[\p{L}\p{N})\]]$/u.test(before.text) &&
      /^[+\-\u2212]?\d+$/.test(first.text) &&
      raised(first, before)
    ) {
      cuts.add(words.length);
    }
    for (const word of item.words ?? []) words.push(word);
  }
  if (cuts.size === 0) return block;

  const tokens = block.text.split(" ");
  const written = pairsIn(tokens);
  const exponents = new Set<number>();
  for (const [pair, printed] of pairsIn(words.map((w) => w.text))) {
    const found = written.get(pair);
    // The text can hold the same two numbers elsewhere: only the same count tells which is which.
    if (found?.length !== printed.length) continue;
    printed.forEach((at, i) => {
      if (cuts.has(at)) exponents.add(found[i] as number);
    });
  }
  const text = tokens
    .map((t, i) => (exponents.has(i) ? `<sup>${t}</sup>` : i === 0 ? t : ` ${t}`))
    .join("");
  return { ...block, text };
}

type Placed = LayoutBlock & { bbox: Rect };

/** Whether OCR read every word of a block of text that has a place on the page. */
function scanned(block: LayoutBlock, page: LiteParsePage): block is Placed {
  const indices = block.textItemIndices ?? [];
  return (
    block.bbox !== undefined &&
    ["paragraph", "heading", "list_item"].includes(block.kind) &&
    indices.length > 0 &&
    indices.every((i) => page.textItems?.[i]?.confidence !== undefined)
  );
}

const overlaps = (a: Rect, b: Rect): boolean => a.x < right(b) && b.x < right(a);

/**
 * Reads the columns of a scanned page down to their end. Where paragraphs of both columns happen to
 * end at the same height, LiteParse cuts the page there and reads the columns above the cut, then
 * those below it. The parts are the same columns when their left edges agree, each holds running text
 * and the cut is no higher than the space between two paragraphs. Any other order stays.
 */
export function readColumnsDown(blocks: LayoutBlock[], page: LiteParsePage): LayoutBlock[] {
  const heights = (page.textItems ?? [])
    .flatMap((i) => (i.confidence !== undefined && i.height ? [i.height] : []))
    .sort((a, b) => a - b);
  const lineHeight = heights[Math.floor(heights.length / 2)];
  if (lineHeight === undefined) return blocks;
  const out = [...blocks];
  const placed = out.map((b) => (scanned(b, page) ? b : undefined));

  /** The end of the run of blocks from `from` in direction `step` that `belongs` accepts. */
  const run = (from: number, step: 1 | -1, belongs: (b: Placed) => boolean): number => {
    let i = from;
    for (let b = placed[i]; b && belongs(b); b = placed[i]) i += step;
    return i;
  };
  const edges = (from: number, to: number) => {
    const part = placed.slice(from, to) as Placed[];
    return {
      left: Math.min(...part.map((b) => b.bbox.x)),
      right: Math.max(...part.map((b) => b.bbox.x + b.bbox.width)),
      top: Math.min(...part.map((b) => b.bbox.y)),
      bottom: Math.max(...part.map((b) => bottom(b.bbox))),
      prose: part.some((b) => b.kind === "paragraph" && b.bbox.height > lineHeight * 2),
    };
  };

  for (let k = 2; k < out.length; k++) {
    const last = placed[k - 1]?.bbox;
    const next = placed[k]?.bbox;
    // The start of the lower left part: it follows the upper right part and lies to its left.
    if (!last || !next || right(next) >= last.x) continue;
    const start2 = run(k - 1, -1, (b) => overlaps(b.bbox, last) && b.bbox.x > right(next)) + 1;
    const right1 = edges(start2, k);
    const inLeft = (b: Placed) => overlaps(b.bbox, next) && right(b.bbox) < right1.left;
    const start1 = run(start2 - 1, -1, inLeft) + 1;
    const end1 = run(k, 1, inLeft);
    if (start1 === start2) continue;
    const left1 = edges(start1, start2);
    const left2 = edges(k, end1);
    const gutter = Math.max(left1.right, left2.right);
    const end2 = run(end1, 1, (b) => overlaps(b.bbox, last) && b.bbox.x > gutter);
    if (end2 === end1) continue;
    const right2 = edges(end1, end2);
    const cut = Math.min(left2.top, right2.top) - Math.max(left1.bottom, right1.bottom);
    if (
      ![left1, right1, left2, right2].every((p) => p.prose) ||
      left2.top < left1.bottom - lineHeight / 2 ||
      right2.top < right1.bottom - lineHeight / 2 ||
      cut >= lineHeight * 2 ||
      Math.abs(left1.left - left2.left) > lineHeight ||
      Math.abs(right1.left - right2.left) > lineHeight
    ) {
      continue;
    }
    for (const list of [out, placed] as LayoutBlock[][]) {
      const upperRight = list.slice(start2, k);
      list.splice(start2, end1 - start2, ...list.slice(k, end1), ...upperRight);
    }
    k = end1;
  }
  return out;
}
