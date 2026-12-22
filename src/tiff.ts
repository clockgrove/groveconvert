/**
 * Offsets of a TIFF's page directories, in order, without thumbnails; undefined when the bytes
 * are not a classic TIFF or its chain of directories is broken. Stops after `max` + 1.
 */
export function tiffDirectories(bytes: Uint8Array, max: number): number[] | undefined {
  if (bytes.byteLength < 8) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const order = view.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) return undefined;
  const little = order === 0x4949;
  if (view.getUint16(2, little) !== 42) return undefined;
  const offsets: number[] = [];
  const seen = new Set<number>();
  let at = view.getUint32(4, little);
  while (at !== 0 && offsets.length <= max) {
    if (seen.has(at) || at + 2 > bytes.byteLength) return undefined;
    const entries = view.getUint16(at, little);
    const next = at + 2 + 12 * entries;
    if (next + 4 > bytes.byteLength) return undefined;
    seen.add(at);
    let thumbnail = false;
    for (let i = 0; i < entries; i++) {
      const entry = at + 2 + 12 * i;
      // NewSubfileType, whose lowest bit marks a reduced copy of another image.
      if (view.getUint16(entry, little) !== 254) continue;
      thumbnail = (view.getUint32(entry + 8, little) & 1) === 1;
    }
    if (!thumbnail) offsets.push(at);
    at = view.getUint32(next, little);
  }
  return offsets;
}

/** The same TIFF with the page at `offset` first, so a reader of one page reads that one. */
export function tiffStartingAt(bytes: Uint8Array, offset: number): Uint8Array {
  const copy = Uint8Array.from(bytes);
  new DataView(copy.buffer).setUint32(4, offset, copy[0] === 0x49);
  return copy;
}
