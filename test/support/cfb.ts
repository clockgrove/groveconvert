const SECTOR = 512;
const MINI = 64;
const CUTOFF = 4096;
const END = 0xfffffffe;
const FREE = 0xffffffff;
const FAT_ENTRIES = SECTOR / 4;

export interface CfbStream {
  name: string;
  data: Uint8Array;
  /** Present for a storage: its streams and storages. */
  children?: CfbStream[];
}

const byName = (a: CfbStream, b: CfbStream) =>
  a.name.length - b.name.length || (a.name.toUpperCase() < b.name.toUpperCase() ? -1 : 1);

/** Directory order: siblings are contiguous, each storage's children follow its sibling group. */
function layout(
  roots: readonly CfbStream[],
): Array<{ s: CfbStream; right: number; child: number }> {
  const out: Array<{ s: CfbStream; right: number; child: number }> = [];
  const place = (group: readonly CfbStream[]): number => {
    if (group.length === 0) return FREE;
    const sorted = [...group].sort(byName);
    const first = out.length + 1;
    for (const [i, s] of sorted.entries()) {
      out.push({ s, right: i + 1 < sorted.length ? first + i + 1 : FREE, child: FREE });
    }
    sorted.forEach((s, i) => {
      const node = out[first - 1 + i];
      if (node && s.children) node.child = place(s.children);
    });
    return first;
  };
  place(roots);
  return out;
}

const dataStreams = (nodes: Array<{ s: CfbStream }>) =>
  nodes.filter((n) => !n.s.children).map((n) => n.s);

const ceilDiv = (a: number, b: number) => Math.ceil(a / b);

/**
 * Writes a version 3 compound file with one FAT sector: a root storage holding flat streams.
 * Streams under 4096 bytes go to the mini stream. The directory is a right-leaning chain
 * ordered by name length then upper-cased name, which is a valid (all black) search tree.
 */
export function buildCfb(streams: readonly CfbStream[]): Uint8Array {
  const nodes = layout(streams);
  const sorted = dataStreams(nodes);
  const small = sorted.filter((s) => s.data.length > 0 && s.data.length < CUTOFF);
  const large = sorted.filter((s) => s.data.length >= CUTOFF);

  const miniStart = new Map<CfbStream, number>();
  let miniCount = 0;
  for (const s of small) {
    miniStart.set(s, miniCount);
    miniCount += ceilDiv(s.data.length, MINI);
  }
  const miniBytes = new Uint8Array(miniCount * MINI);
  for (const s of small) miniBytes.set(s.data, (miniStart.get(s) ?? 0) * MINI);

  const dirSectors = ceilDiv(nodes.length + 1, 4);
  const miniFatSectors = ceilDiv(miniCount, FAT_ENTRIES);
  const miniStreamSectors = ceilDiv(miniBytes.length, SECTOR);

  // Sector order: FAT, directory, mini FAT, mini stream, large streams.
  const dirFirst = 1;
  const miniFatFirst = dirFirst + dirSectors;
  const miniStreamFirst = miniFatFirst + miniFatSectors;
  let next = miniStreamFirst + miniStreamSectors;
  const largeStart = new Map<CfbStream, number>();
  for (const s of large) {
    largeStart.set(s, next);
    next += ceilDiv(s.data.length, SECTOR);
  }
  const total = next;
  if (total > FAT_ENTRIES) throw new Error("compound file too large for one FAT sector");

  const fat = new Uint32Array(FAT_ENTRIES).fill(FREE);
  fat[0] = 0xfffffffd;
  const chain = (first: number, count: number) => {
    for (let i = 0; i < count; i++) fat[first + i] = i === count - 1 ? END : first + i + 1;
  };
  chain(dirFirst, dirSectors);
  if (miniFatSectors > 0) chain(miniFatFirst, miniFatSectors);
  if (miniStreamSectors > 0) chain(miniStreamFirst, miniStreamSectors);
  for (const s of large) chain(largeStart.get(s) ?? 0, ceilDiv(s.data.length, SECTOR));

  const out = new Uint8Array(SECTOR * (1 + total));
  const view = new DataView(out.buffer);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  view.setUint16(24, 0x3e, true);
  view.setUint16(26, 3, true);
  view.setUint16(28, 0xfffe, true);
  view.setUint16(30, 9, true);
  view.setUint16(32, 6, true);
  view.setUint32(44, 1, true);
  view.setUint32(48, dirFirst, true);
  view.setUint32(56, CUTOFF, true);
  view.setUint32(60, miniFatSectors > 0 ? miniFatFirst : END, true);
  view.setUint32(64, miniFatSectors, true);
  view.setUint32(68, END, true);
  for (let i = 0; i < 109; i++) view.setUint32(76 + i * 4, i === 0 ? 0 : FREE, true);

  const sectorAt = (index: number) => SECTOR * (1 + index);
  for (let i = 0; i < FAT_ENTRIES; i++) view.setUint32(sectorAt(0) + i * 4, fat[i] ?? FREE, true);

  const entry = (
    index: number,
    name: string,
    type: number,
    right: number,
    child: number,
    start: number,
    size: number,
  ) => {
    const at = sectorAt(dirFirst) + index * 128;
    for (let i = 0; i < name.length; i++) view.setUint16(at + i * 2, name.charCodeAt(i), true);
    view.setUint16(at + 64, name.length === 0 ? 0 : (name.length + 1) * 2, true);
    out[at + 66] = type;
    out[at + 67] = 1;
    view.setUint32(at + 68, FREE, true);
    view.setUint32(at + 72, right, true);
    view.setUint32(at + 76, child, true);
    view.setUint32(at + 116, start, true);
    view.setUint32(at + 120, size, true);
  };
  entry(
    0,
    "Root Entry",
    5,
    FREE,
    nodes.length > 0 ? 1 : FREE,
    miniStreamSectors > 0 ? miniStreamFirst : END,
    miniBytes.length,
  );
  nodes.forEach(({ s, right, child }, i) => {
    if (s.children) {
      entry(i + 1, s.name, 1, right, child, 0, 0);
      return;
    }
    const start = s.data.length === 0 ? END : (largeStart.get(s) ?? miniStart.get(s) ?? END);
    entry(i + 1, s.name, 2, right, child, start, s.data.length);
  });
  for (let i = nodes.length + 1; i < dirSectors * 4; i++) entry(i, "", 0, FREE, FREE, 0, 0);

  for (let i = 0; i < miniCount; i++) {
    const next = i + 1;
    const owner = small.find(
      (s) =>
        (miniStart.get(s) ?? 0) <= i && i < (miniStart.get(s) ?? 0) + ceilDiv(s.data.length, MINI),
    );
    const last = owner && (miniStart.get(owner) ?? 0) + ceilDiv(owner.data.length, MINI) - 1;
    view.setUint32(sectorAt(miniFatFirst) + i * 4, i === last ? END : next, true);
  }
  for (let i = miniCount; i < miniFatSectors * FAT_ENTRIES; i++) {
    view.setUint32(sectorAt(miniFatFirst) + i * 4, FREE, true);
  }
  out.set(miniBytes, sectorAt(miniStreamFirst));
  for (const s of large) out.set(s.data, sectorAt(largeStart.get(s) ?? 0));
  return out;
}
