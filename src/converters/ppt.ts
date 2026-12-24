import { readCfb } from "../cfb.ts";

/** A cell of a slide's table: where it lies, from 0, and its text without white space. */
export interface PptCell {
  row: number;
  column: number;
  rowSpan: number;
  colSpan: number;
  text: string;
}

export interface PptTable {
  rows: number;
  columns: number;
  /** In the order the file gives them, which is the order anydoc reads them in. */
  cells: PptCell[];
}

export interface PptSlides {
  count: number;
  /** The tables of a slide, in reading order. */
  tables(index: number): PptTable[];
  /** A presentation with only that slide; undefined when the file does not hold it. */
  only(index: number): Uint8Array | undefined;
}

const DOCUMENT = 0x3e8;
const SLIDE = 0x3ee;
const SLIDE_PERSIST = 0x3f3;
const MASTER = 0x3f8;
const NOTES = 0x3f0;
const NOTES_ATOM = 0x3f1;
const TEXT_CHARS = 0xfa0;
const TEXT_BYTES = 0xfa8;
const SLIDE_LIST = 0xff0;
const USER_EDIT = 0xff5;
const PERSIST_DIRECTORY = 0x1772;
const GROUP = 0xf003;
const SHAPE = 0xf004;
const SHAPE_ATOM = 0xf00a;
const TEXT_BOX = 0xf00d;
const CHILD_ANCHOR = 0xf00f;
const SHAPE_OPTIONS = [0xf00b, 0xf121, 0xf122];
const TABLE_PROPERTIES = 0x39f;
const LINE = 20;
const MAX_DEPTH = 32;
/** Above PowerPoint's own limit of 75 by 75. */
const MAX_CELLS = 10_000;

interface Rec {
  type: number;
  instance: number;
  container: boolean;
  /** Bounds of the content; the header is the 8 bytes before `at`. */
  at: number;
  end: number;
}

/** White space, control and private-use characters, which anydoc changes or drops. */
export const bare = (text: string): string => text.replace(/[\s\p{Cc}\p{Co}]/gu, "");

function record(data: Buffer, at: number, limit = data.length): Rec | undefined {
  if (at < 0 || at + 8 > limit) return undefined;
  const head = data.readUInt16LE(at);
  const end = at + 8 + data.readUInt32LE(at + 4);
  if (end > limit) return undefined;
  return {
    type: data.readUInt16LE(at + 2),
    instance: head >> 4,
    container: (head & 15) === 15,
    at: at + 8,
    end,
  };
}

function children(data: Buffer, parent: Rec): Rec[] {
  const out: Rec[] = [];
  for (let at = parent.at; ; ) {
    const next = record(data, at, parent.end);
    if (!next) return out;
    out.push(next);
    at = next.end;
  }
}

/** Reads the persist directory, newest edit first: where each object starts, by its id. */
function persisted(data: Buffer, edit: number): Map<number, number> | undefined {
  const offsets = new Map<number, number>();
  const seen = new Set<number>();
  for (let at = edit; at !== 0; ) {
    const user = record(data, at);
    if (user?.type !== USER_EDIT || user.end - user.at < 20 || seen.has(at)) return undefined;
    seen.add(at);
    const directory = record(data, data.readUInt32LE(user.at + 12));
    if (directory?.type !== PERSIST_DIRECTORY) return undefined;
    for (let p = directory.at; p + 4 <= directory.end; ) {
      const entry = data.readUInt32LE(p);
      p += 4;
      const first = entry & 0xfffff;
      for (let i = 0; i < entry >>> 20 && p + 4 <= directory.end; i++, p += 4)
        if (!offsets.has(first + i)) offsets.set(first + i, data.readUInt32LE(p));
    }
    at = data.readUInt32LE(user.at + 8);
  }
  return offsets;
}

/** Distinct edges in order. Those within 2 units (1/288 inch) are one, as rounding moves them. */
function edges(values: number[]): number[] {
  const out: number[] = [];
  for (const v of [...values].sort((a, b) => a - b))
    if (out.length === 0 || v - (out.at(-1) as number) > 2) out.push(v);
  return out;
}

const isTable = (data: Buffer, shape: Rec): boolean =>
  children(data, shape).some((r) => {
    if (!SHAPE_OPTIONS.includes(r.type)) return false;
    for (let i = 0, p = r.at; i < r.instance && p + 6 <= r.end; i++, p += 6)
      if ((data.readUInt16LE(p) & 0x3fff) === TABLE_PROPERTIES)
        return (data.readUInt32LE(p + 2) & 1) === 1;
    return false;
  });

/** The grid of a table's group of shapes, one per cell, from where the shapes lie. */
function tableOf(data: Buffer, shapes: Rec[]): PptTable | undefined {
  const boxes: { left: number; top: number; right: number; bottom: number; text: string }[] = [];
  for (const shape of shapes) {
    const parts = children(data, shape);
    const anchor = parts.find((r) => r.type === CHILD_ANCHOR);
    // The table's borders are lines beside the cells.
    if (parts.some((r) => r.type === SHAPE_ATOM && r.instance === LINE)) continue;
    if (!anchor || anchor.end - anchor.at < 16) return undefined;
    const text = parts
      .filter((r) => r.type === TEXT_BOX)
      .flatMap((r) => children(data, r))
      .map((r) =>
        r.type === TEXT_CHARS
          ? data.toString("utf16le", r.at, r.end)
          : r.type === TEXT_BYTES
            ? data.toString("latin1", r.at, r.end)
            : "",
      )
      .join("");
    const [left, top, right, bottom] = [0, 4, 8, 12].map((o) => data.readInt32LE(anchor.at + o));
    boxes.push({ left, top, right, bottom, text: bare(text) } as (typeof boxes)[number]);
  }
  const lefts = edges(boxes.map((b) => b.left));
  const tops = edges(boxes.map((b) => b.top));
  if (Math.max(boxes.length, lefts.length * tops.length) > MAX_CELLS) return undefined;
  const before = (list: number[], v: number) => list.filter((e) => e < v - 2).length;
  const cells = boxes.map((b) => {
    const row = before(tops, b.top);
    const column = before(lefts, b.left);
    return {
      row,
      column,
      rowSpan: Math.max(1, before(tops, b.bottom) - row),
      colSpan: Math.max(1, before(lefts, b.right) - column),
      text: b.text,
    };
  });
  // Cells that share a place, or a sparse grid, are not a table this reads.
  const taken = new Set<number>();
  for (const c of cells)
    for (let r = c.row; r < c.row + c.rowSpan; r++)
      for (let k = c.column; k < c.column + c.colSpan; k++) {
        const slot = r * lefts.length + k;
        if (taken.has(slot)) return undefined;
        taken.add(slot);
      }
  if (cells.length === 0 || taken.size !== lefts.length * tops.length) return undefined;
  return { rows: tops.length, columns: lefts.length, cells };
}

function tablesIn(data: Buffer, parent: Rec, depth = 0): PptTable[] {
  if (depth > MAX_DEPTH) return [];
  return children(data, parent).flatMap((r) => {
    if (!r.container) return [];
    if (r.type === GROUP) {
      const [group, ...shapes] = children(data, r).filter((c) => c.type === SHAPE);
      if (group && isTable(data, group)) return tableOf(data, shapes) ?? [];
    }
    return tablesIn(data, r, depth + 1);
  });
}

const SECTOR = 4096;
const FREE = 0xffffffff;
const END = 0xfffffffe;

/** A compound file with two streams in its root. */
function compound(user: Buffer, document: Buffer): Uint8Array | undefined {
  // A stream shorter than this would need the second, small-sector table.
  const streams = [
    Buffer.concat([user, Buffer.alloc(Math.max(0, SECTOR - user.length))]),
    document,
  ];
  if (document.length < SECTOR) streams[1] = Buffer.concat([document, Buffer.alloc(SECTOR)]);
  const lengths = streams.map((s) => Math.ceil(s.length / SECTOR));
  const used = 1 + lengths.reduce((a, b) => a + b, 0);
  const fats = Math.ceil(used / (SECTOR / 4 - 1));
  if (fats > 109) return undefined;
  const out = Buffer.alloc((1 + fats + used) * SECTOR);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  [0x3e, 4, 0xfffe, 12, 6].forEach((v, i) => {
    out.writeUInt16LE(v, 0x18 + i * 2);
  });
  [1, fats, fats, 0, SECTOR, END, 0, END, 0].forEach((v, i) => {
    out.writeUInt32LE(v, 0x28 + i * 4);
  });
  for (let i = 0; i < 109; i++) out.writeUInt32LE(i < fats ? i : FREE, 0x4c + i * 4);
  const fat = out.subarray(SECTOR, (1 + fats) * SECTOR).fill(0xff);
  const directory = out.subarray((1 + fats) * SECTOR, (2 + fats) * SECTOR);
  for (let i = 0; i < fats; i++) fat.writeUInt32LE(0xfffffffd, i * 4);
  fat.writeUInt32LE(END, fats * 4);
  const entry = (i: number, name: string, type: number, links: number[], start = 0, size = 0) => {
    const at = i * 128;
    directory.write(name, at, "utf16le");
    directory.writeUInt16LE(name ? name.length * 2 + 2 : 0, at + 0x40);
    directory.set([type, 1], at + 0x42);
    links.forEach((link, n) => {
      directory.writeUInt32LE(link, at + 0x44 + n * 4);
    });
    directory.writeUInt32LE(start, at + 0x74);
    directory.writeUInt32LE(size, at + 0x78);
  };
  for (let i = 3; i < SECTOR / 128; i++) entry(i, "", 0, [FREE, FREE, FREE]);
  entry(0, "Root Entry", 5, [FREE, FREE, 1], END);
  let next = fats + 1;
  streams.forEach((stream, i) => {
    const count = lengths[i] as number;
    if (i === 0) entry(1, "Current User", 2, [FREE, 2, FREE], next, stream.length);
    else entry(2, "PowerPoint Document", 2, [FREE, FREE, FREE], next, stream.length);
    out.set(stream, (next + 1) * SECTOR);
    for (let n = 0; n < count; n++)
      fat.writeUInt32LE(n + 1 < count ? next + n + 1 : END, (next + n) * 4);
    next += count;
  });
  return out;
}

/**
 * The slides of a legacy presentation, in the order its own slide list gives. anydoc returns one run
 * of blocks for the whole file, with each table cell a paragraph, so which slide a block is on and how
 * cells lie has to be read from the file. Undefined when the list does not read.
 */
export function pptSlides(bytes: Uint8Array): PptSlides | undefined {
  const file = readCfb(bytes);
  const user = file?.stream("Current User");
  const stream = file?.stream("PowerPoint Document");
  if (!user || !stream || user.length < 20) return undefined;
  const current = Buffer.from(user);
  const data = Buffer.from(stream.buffer, stream.byteOffset, stream.byteLength);
  const editAt = current.readUInt32LE(16);
  const offsets = persisted(data, editAt);
  const edit = record(data, editAt);
  if (!offsets || !edit) return undefined;
  const objectAt = (id: number): Rec | undefined => {
    const at = offsets.get(id);
    return at === undefined ? undefined : record(data, at);
  };
  const documentId = data.readUInt32LE(edit.at + 16);
  const document = objectAt(documentId);
  if (document?.type !== DOCUMENT) return undefined;
  const list = children(data, document).find((r) => r.type === SLIDE_LIST && r.instance === 0);
  if (!list) return undefined;
  // Each slide's entry, and up to the next one the text of its placeholders.
  const entries = children(data, list).filter(
    (r) => r.type === SLIDE_PERSIST && r.end - r.at >= 16,
  );
  const ids = entries.map((r) => data.readUInt32LE(r.at));
  if (ids.length === 0) return undefined;
  /** The document's own record with only one slide in its list. */
  const documentWith = (index: number): Buffer => {
    const from = (entries[index] as Rec).at - 8;
    const next = entries[index + 1];
    const to = next ? next.at - 8 : list.end;
    const out = Buffer.concat([
      data.subarray(document.at - 8, list.at),
      data.subarray(from, to),
      data.subarray(list.end, document.end),
    ]);
    out.writeUInt32LE(out.length - 8, 4);
    out.writeUInt32LE(to - from, list.at - 8 - (document.at - 8) + 4);
    return out;
  };
  const slideAt = (index: number): Rec | undefined => {
    const slide = objectAt(ids[index] as number);
    return slide?.type === SLIDE ? slide : undefined;
  };
  /** The number a slide's notes name it by; undefined for anything else. */
  const notesOf = (object: Rec): number | undefined => {
    if (object.type !== NOTES) return undefined;
    const atom = children(data, object).find((r) => r.type === NOTES_ATOM && r.end - r.at >= 4);
    return atom ? data.readUInt32LE(atom.at) : -1;
  };
  const listed = new Set(ids);
  const shared = [...offsets.keys()].flatMap((id) => {
    const object = listed.has(id) || id === documentId ? undefined : objectAt(id);
    return object && [MASTER, NOTES, SLIDE].includes(object.type)
      ? [{ id, of: notesOf(object), bytes: data.subarray(object.at - 8, object.end) }]
      : [];
  });
  return {
    count: ids.length,
    tables(index) {
      const slide = slideAt(index);
      return slide ? tablesIn(data, slide) : [];
    },
    only(index) {
      const slide = slideAt(index);
      if (!slide) return undefined;
      const number = data.readUInt32LE((entries[index] as Rec).at + 12);
      const kept = [
        { id: documentId, bytes: documentWith(index) },
        ...shared.filter((o) => o.of === undefined || o.of === number),
        { id: ids[index] as number, bytes: data.subarray(slide.at - 8, slide.end) },
      ];
      const directory = Buffer.alloc(8 + kept.length * 8);
      directory.writeUInt16LE(PERSIST_DIRECTORY, 2);
      directory.writeUInt32LE(kept.length * 8, 4);
      let at = 0;
      kept.forEach(({ id, bytes: object }, i) => {
        directory.writeUInt32LE(((1 << 20) | id) >>> 0, 8 + i * 8);
        directory.writeUInt32LE(at, 12 + i * 8);
        at += object.length;
      });
      const last = Buffer.from(data.subarray(edit.at - 8, edit.end));
      last.writeUInt32LE(0, 8 + 8);
      last.writeUInt32LE(at, 8 + 12);
      const head = Buffer.from(current);
      head.writeUInt32LE(at + directory.length, 16);
      return compound(head, Buffer.concat([...kept.map((k) => k.bytes), directory, last]));
    },
  };
}
