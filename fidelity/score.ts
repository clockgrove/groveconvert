import type { Nodes, TableRow } from "mdast";
import { parse, phrasing, words as split } from "../benchmark/score.ts";
import type { CanonicalDocument } from "../src/index.ts";
import { contains, type Place, type Reference, type Value } from "./reference.ts";

/** How many of `of` were right. */
export interface Tally {
  got: number;
  of: number;
}

export const scoreNames = ["text", "order", "values", "cites"] as const;
export type ScoreName = (typeof scoreNames)[number];

/** What one document scored. */
export interface Scores extends Record<ScoreName, Tally> {
  /** Words of the passages that are in the output, each passage in one run. */
  text: Tally;
  /** Passages found one after the other as in the source. */
  order: Tally;
  /** Values found exact in their row and column, or in their sentence. */
  values: Tally;
  /** Passages and values found whose segments are anchored to the right page, sheet range or slide. */
  cites: Tally;
}

/** Share of a passage's words that must be right for it to count as found. */
export const foundAt = 0.6;

/** Words, with those on either side of a dash told apart. */
const words = (text: string): string[] => split(text.replaceAll("\u2014", " "));

interface Word {
  text: string;
  /** Where the text it came from starts in the markdown. */
  offset: number;
}

const offsetOf = (node: Nodes): number => node.position?.start.offset ?? 0;

/** The words a reader sees, in order, each with its place in the markdown. */
function readWords(tree: Nodes): Word[] {
  let text = "";
  const starts: { at: number; offset: number }[] = [];
  const add = (piece: string, node: Nodes) => {
    starts.push({ at: text.length, offset: offsetOf(node) });
    text += piece;
  };
  const walk = (node: Nodes): void => {
    if (node.type === "html") {
      add(node.value.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, ""), node);
    } else if ("value" in node) add(node.value, node);
    else if (node.type === "break") add(" ", node);
    else if ("children" in node) {
      const block = !phrasing.has(node.type);
      if (block) add("\n", node);
      for (const child of node.children) walk(child);
      if (block) text += "\n";
    }
  };
  walk(tree);
  const out: Word[] = [];
  let piece = 0;
  for (const match of text.matchAll(/\S+/g)) {
    while ((starts[piece + 1]?.at ?? Infinity) <= match.index) piece++;
    const offset = starts[piece]?.offset ?? 0;
    for (const word of words(match[0])) out.push({ text: word, offset });
  }
  return out;
}

interface Match {
  /** First and last word in the output, inclusive. */
  from: number;
  to: number;
}

/** The runs of the output nearest to `sought` by word edits, and how many words they get right. */
export function nearest(sought: string[], output: string[]): { right: number; matches: Match[] } {
  // Row i holds, for each end in the output, the fewest edits that turn a run ending there into
  // the first i sought words, and where that run starts.
  let edits = new Uint32Array(output.length + 1);
  let from = Uint32Array.from(edits, (_, j) => j);
  sought.forEach((word, i) => {
    const nextEdits = new Uint32Array(output.length + 1);
    const nextFrom = new Uint32Array(output.length + 1);
    nextEdits[0] = i + 1;
    for (let j = 1; j <= output.length; j++) {
      const swap = (edits[j - 1] as number) + (word === output[j - 1] ? 0 : 1);
      const lost = (edits[j] as number) + 1;
      const extra = (nextEdits[j - 1] as number) + 1;
      const best = Math.min(swap, lost, extra);
      nextEdits[j] = best;
      nextFrom[j] = (
        best === swap ? from[j - 1] : best === lost ? from[j] : nextFrom[j - 1]
      ) as number;
    }
    edits = nextEdits;
    from = nextFrom;
  });
  const least = edits.reduce((a, b) => Math.min(a, b), sought.length);
  const matches: Match[] = [];
  if (least < sought.length) {
    edits.forEach((n, j) => {
      if (n === least && j > (from[j] as number))
        matches.push({ from: from[j] as number, to: j - 1 });
    });
  }
  return { right: sought.length - least, matches };
}

/** The most items that can be taken in order, one of each item's positions, each after the last. */
export function longestRun(positions: number[][]): number {
  // ends[n] is the earliest place a run of n + 1 items can end.
  const ends: number[] = [];
  for (const options of positions) {
    for (const at of [...options].sort((a, b) => b - a)) {
      const n = ends.findIndex((end) => end >= at);
      if (n === -1) ends.push(at);
      else ends[n] = at;
    }
  }
  return ends.length;
}

const plain = (text: string): string => words(text).join(" ");

interface GridCell {
  text: string;
  offset: number;
}

function gridsIn(node: Nodes, into: GridCell[][][] = []): GridCell[][][] {
  if (node.type === "table") {
    into.push(
      node.children.map((row: TableRow) =>
        row.children.map((cell) => ({
          text: readWords(cell)
            .map((w) => w.text)
            .join(" "),
          offset: offsetOf(cell),
        })),
      ),
    );
  } else if ("children" in node) for (const child of node.children) gridsIn(child, into);
  return into;
}

/** Whether `labels` head column `x` above row `y`. Only the last must be in the column itself. */
function headed(grid: GridCell[][], y: number, x: number, labels: string[]): boolean {
  return labels.every((label, i) => {
    for (const row of grid.slice(0, y)) {
      let at = x;
      // A header that spans columns stands in the first of them, with blanks after it.
      if (i < labels.length - 1) while (at > 0 && !row[at]?.text) at--;
      if (row[at]?.text === plain(label)) return true;
    }
    return false;
  });
}

/** Where a value stands in its context, as offsets in the markdown. */
function findValue(v: Value, output: Word[], grids: GridCell[][][]): number[][] {
  if ("text" in v) {
    const sought = words(v.text.replace("{}", () => v.value));
    const found: number[][] = [];
    for (let i = 0; i + sought.length <= output.length; i++) {
      if (sought.every((w, j) => w === output[i + j]?.text))
        found.push(output.slice(i, i + sought.length).map((w) => w.offset));
    }
    return found;
  }
  const value = plain(v.value);
  const labels = v.row.map(plain);
  return grids.flatMap((grid) =>
    grid.flatMap((row, y) => {
      const others = (x: number) => row.filter((_, i) => i !== x).map((c) => c.text);
      return row.flatMap((cell, x) =>
        cell.text === value &&
        labels.every((label) => others(x).includes(label)) &&
        headed(grid, y, x, v.column)
          ? [[cell.offset]]
          : [],
      );
    }),
  );
}

type Anchor = CanonicalDocument["anchors"][number];

/** The page, slide or sheet range an anchor names, to tell places apart; undefined for other anchors. */
function nameOf(anchor: Anchor): string | undefined {
  if ("page" in anchor) return `page ${anchor.page}`;
  if ("slide" in anchor) return `slide ${anchor.slide}`;
  if ("sheet" in anchor) return `${anchor.sheet}!${anchor.range}`;
  return undefined;
}

function names(anchor: Anchor, at: Place): boolean {
  if ("page" in at) return "page" in anchor && anchor.page === at.page;
  if ("slide" in at) return "slide" in anchor && anchor.slide === at.slide;
  return (
    "sheet" in anchor &&
    anchor.sheet === at.sheet &&
    contains(anchor.range, at.cell) &&
    contains(at.within, anchor.range)
  );
}

const showPlace = (at: Place): string =>
  "page" in at ? `page ${at.page}` : "slide" in at ? `slide ${at.slide}` : `${at.sheet}!${at.cell}`;

const brief = (text: string): string =>
  text.length > 60 ? `${text.slice(0, 57).trimEnd()}...` : text;

const showValue = (v: Value): string =>
  "text" in v
    ? `"${brief(v.text.replace("{}", () => v.value))}"`
    : `"${v.value}" (${brief(v.row.join(", "))}; ${brief(v.column.join(", "))})`;

/** Scores a conversion against the checked answers, with a line for each miss. */
export function score(
  doc: Pick<CanonicalDocument, "markdown" | "anchors" | "segments">,
  reference: Reference,
): { scores: Scores; misses: string[] } {
  const tree = parse(doc.markdown);
  const output = readWords(tree);
  const texts = output.map((w) => w.text);
  const grids = gridsIn(tree);
  const byId = new Map(doc.anchors.map((a) => [a.id, a]));
  const misses: string[] = [];
  const scores: Scores = {
    text: { got: 0, of: 0 },
    order: { got: 0, of: reference.passages.length },
    values: { got: 0, of: reference.values.length },
    cites: { got: 0, of: 0 },
  };

  /** Every segment the item stands in must name its place, and at most one neighbour of it. */
  const cited = (offsets: number[], at: Place): boolean =>
    offsets.every((offset) => {
      const anchors = doc.segments
        .filter((s) => s.start <= offset && offset < s.end)
        .flatMap((s) => s.anchors.flatMap((id) => byId.get(id) ?? []));
      return (
        anchors.some((a) => names(a, at)) &&
        new Set(anchors.map(nameOf).filter((n) => n !== undefined)).size <= 2
      );
    });
  const cite = (found: number[][], at: Place, shown: string) => {
    scores.cites.of++;
    if (found.some((offsets) => cited([...new Set(offsets)], at))) scores.cites.got++;
    else misses.push(`cites: ${showPlace(at)} not cited for ${shown}`);
  };

  const positions = reference.passages.map((p) => {
    const sought = words(p.text);
    const { right, matches } = nearest(sought, texts);
    scores.text.got += right;
    scores.text.of += sought.length;
    const shown = `"${brief(p.text)}"`;
    if (right < sought.length)
      misses.push(`text: ${showPlace(p.at)}, ${right} of ${sought.length} words of ${shown}`);
    if (right / sought.length < foundAt) return [];
    cite(
      matches.map((m) => output.slice(m.from, m.to + 1).map((w) => w.offset)),
      p.at,
      shown,
    );
    return matches.map((m) => m.from);
  });
  scores.order.got = longestRun(positions);
  if (scores.order.got < scores.order.of)
    misses.push(`order: ${scores.order.got} of ${scores.order.of} passages found in order`);

  for (const v of reference.values) {
    const found = findValue(v, output, grids);
    // A second match could hide that the first went wrong.
    if (found.length !== 1) {
      const why = found.length === 0 ? "not found in context" : `found ${found.length} times`;
      misses.push(`values: ${showPlace(v.at)}, ${showValue(v)} ${why}`);
      continue;
    }
    scores.values.got++;
    cite(found, v.at, showValue(v));
  }
  return { scores, misses };
}
