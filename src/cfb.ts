const END_OF_CHAIN = 0xfffffffe;

interface Entry {
  name: string;
  /** 1 storage, 2 stream, 5 root. */
  type: number;
  start: number;
  size: number;
}

/** A compound file, the container of the legacy Office formats and of `.msg`. */
export interface Cfb {
  entries: Entry[];
  /** The bytes of the first stream called `name`; undefined when it is absent or does not read. */
  stream(name: string): Uint8Array | undefined;
}

/** Reads a compound file's directory; undefined when the structure does not read. */
export function readCfb(bytes: Uint8Array): Cfb | undefined {
  if (bytes.length < 512) return undefined;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const shift = dv.getUint16(0x1e, true);
  if (shift !== 9 && shift !== 12) return undefined;
  const size = 1 << shift;
  const sector = (n: number): number | undefined => {
    const at = (n + 1) * size;
    return at + size <= bytes.length ? at : undefined;
  };
  // FAT sector numbers: 109 in the header, the rest in the DIFAT chain.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) fatSectors.push(dv.getUint32(0x4c + i * 4, true));
  const seen = new Set<number>();
  for (let n = dv.getUint32(0x44, true); n < END_OF_CHAIN && !seen.has(n); ) {
    seen.add(n);
    const at = sector(n);
    if (at === undefined) return undefined;
    for (let i = 0; i < size / 4 - 1; i++) fatSectors.push(dv.getUint32(at + i * 4, true));
    n = dv.getUint32(at + size - 4, true);
  }
  const fat = fatSectors.slice(0, dv.getUint32(0x2c, true)).map(sector);
  if (fat.some((at) => at === undefined)) return undefined;
  const next = (n: number): number | undefined => {
    const at = fat[Math.floor((n * 4) / size)];
    return at === undefined ? undefined : dv.getUint32(at + ((n * 4) % size), true);
  };
  /** Where each sector of the chain from `first` is; undefined for a chain that loops or leaves the file. */
  const chain = (first: number): number[] | undefined => {
    const at: number[] = [];
    const visited = new Set<number>();
    for (let n: number | undefined = first; n !== undefined && n < END_OF_CHAIN; n = next(n)) {
      const offset = sector(n);
      if (visited.has(n) || offset === undefined) return undefined;
      visited.add(n);
      at.push(offset);
    }
    return at;
  };
  const joined = (at: number[], length: number): Uint8Array | undefined => {
    if (at.length * size < length) return undefined;
    const out = new Uint8Array(at.length * size);
    at.forEach((from, i) => {
      out.set(bytes.subarray(from, from + size), i * size);
    });
    return out.subarray(0, length);
  };

  const directory = chain(dv.getUint32(0x30, true));
  if (!directory) return undefined;
  const entries: Entry[] = [];
  for (const at of directory) {
    for (let e = at; e < at + size; e += 128) {
      const length = dv.getUint16(e + 0x40, true);
      const type = bytes[e + 0x42] as number;
      if (type === 0 || length < 2 || length > 64) continue;
      entries.push({
        name: Buffer.from(bytes.subarray(e, e + length - 2)).toString("utf16le"),
        type,
        start: dv.getUint32(e + 0x74, true),
        size: dv.getUint32(e + 0x78, true),
      });
    }
  }

  return {
    entries,
    stream(name) {
      const entry = entries.find((e) => e.name === name && e.type === 2);
      if (!entry) return undefined;
      if (entry.size >= dv.getUint32(0x38, true)) {
        const at = chain(entry.start);
        return at && joined(at, entry.size);
      }
      // A small stream lies in 64-byte pieces of the root entry's stream.
      const root = entries.find((e) => e.type === 5);
      const minis = root && chain(root.start);
      const table = chain(dv.getUint32(0x3c, true));
      const store = minis && root && joined(minis, root.size);
      const links = table && joined(table, table.length * size);
      if (!store || !links) return undefined;
      const link = new DataView(links.buffer, links.byteOffset, links.byteLength);
      const out = new Uint8Array(entry.size);
      const visited = new Set<number>();
      let n = entry.start;
      for (let to = 0; to < entry.size; to += 64) {
        if (visited.has(n) || (n + 1) * 4 > links.length || n * 64 >= store.length)
          return undefined;
        visited.add(n);
        out.set(store.subarray(n * 64, n * 64 + Math.min(64, entry.size - to)), to);
        n = link.getUint32(n * 4, true);
      }
      return out;
    },
  };
}
