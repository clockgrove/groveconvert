import type { LayoutBlock, LiteParsePage } from "../liteparse-types.ts";

interface Cell {
  text: string;
  left: number;
  right: number;
}

interface Row {
  cells: Cell[];
  top: number;
  bottom: number;
}

/** Fewest lines that make a table: a header and two rows. Two lines line up by chance too often. */
const MIN_ROWS = 3;

/** The cells of a block that OCR read as one line with wide gaps; undefined for any other block. */
function rowOf(block: LayoutBlock, page: LiteParsePage, lineHeight: number): Row | undefined {
  if (block.kind !== "paragraph" && block.kind !== "heading") return undefined;
  const items = [];
  for (const i of block.textItemIndices ?? []) {
    const { text, x, y, width, height, confidence } = page.textItems?.[i] ?? { text: "" };
    if (text.trim() === "") continue;
    if (confidence === undefined || x === undefined || y === undefined) return undefined;
    items.push({ text: text.trim(), left: x, right: x + (width ?? 0), y, height: height ?? 0 });
  }
  const middles = items.map((i) => i.y + i.height / 2);
  if (Math.max(...middles) - Math.min(...middles) > lineHeight / 2) return undefined;
  const cells: Cell[] = [];
  for (const { text, left, right } of items.sort((a, b) => a.left - b.left)) {
    const last = cells.at(-1);
    if (last && left - last.right < lineHeight * 1.5) {
      last.text += ` ${text}`;
      last.right = Math.max(last.right, right);
    } else {
      cells.push({ text, left, right });
    }
  }
  if (cells.length < 2) return undefined;
  return {
    cells,
    top: Math.min(...items.map((i) => i.y)),
    bottom: Math.max(...items.map((i) => i.y + i.height)),
  };
}

/** Puts each row's cells under the columns of its fullest row; undefined when they do not line up. */
function lineUp(rows: Row[]): string[][] | undefined {
  const fullest = rows.reduce((a, b) => (b.cells.length > a.cells.length ? b : a));
  const columns = fullest.cells.map(({ left, right }) => ({ left, right }));
  const grid: string[][] = [];
  for (const { cells } of rows) {
    const line = columns.map(() => "");
    for (const cell of cells) {
      const over = columns.filter((c) => cell.left < c.right && cell.right > c.left);
      const [column] = over;
      if (!column || over.length > 1) return undefined;
      const at = columns.indexOf(column);
      if (line[at] !== "") return undefined;
      line[at] = cell.text;
      column.left = Math.min(column.left, cell.left);
      column.right = Math.max(column.right, cell.right);
    }
    grid.push(line);
  }
  // Rows seen before a column grew may reach into it.
  return columns.every((c, i) => i === 0 || c.left > (columns[i - 1]?.right ?? 0))
    ? grid
    : undefined;
}

/**
 * Joins lines of a scanned table into one. A scan has no ruling LiteParse can use, so it returns each
 * row as a paragraph or a heading; lines that follow each other and whose words stand in the same
 * columns are a table.
 */
export function joinTableLines(blocks: LayoutBlock[], page: LiteParsePage): LayoutBlock[] {
  const heights = (page.textItems ?? [])
    .filter((i) => i.confidence !== undefined && i.height)
    .map((i) => i.height as number)
    .sort((a, b) => a - b);
  const lineHeight = heights[Math.floor(heights.length / 2)];
  if (lineHeight === undefined) return blocks;
  const rows = blocks.map((b) => rowOf(b, page, lineHeight));
  const out: LayoutBlock[] = [];
  for (let i = 0; i < blocks.length; ) {
    let table: string[][] | undefined;
    let end = i;
    const run: Row[] = [];
    for (let at = i; at < blocks.length; at++) {
      const row = rows[at];
      const above = run.at(-1);
      if (!row || (above && (row.top < above.top || row.top - above.bottom > lineHeight * 4)))
        break;
      run.push(row);
      const grid = lineUp(run);
      if (!grid) break;
      table = grid;
      end = at + 1;
    }
    if (!table || table.length < MIN_ROWS) {
      out.push(blocks[i++] as LayoutBlock);
      continue;
    }
    const joined = blocks.slice(i, end);
    const boxes = joined.flatMap((b) => (b.bbox ? [b.bbox] : []));
    const x = Math.min(...boxes.map((b) => b.x));
    const y = Math.min(...boxes.map((b) => b.y));
    const [header, ...body] = table.map((line) => line.map((text) => ({ text })));
    out.push({
      kind: "table",
      header,
      rows: body,
      bbox: {
        x,
        y,
        width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
        height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
      },
      textItemIndices: joined.flatMap((b) => b.textItemIndices ?? []),
    });
    i = end;
  }
  return out;
}
