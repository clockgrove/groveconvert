/** Reads the coded picture out of a HEIC file and builds HEIF files around coded pictures, so tests can vary the container. */

export interface Coded {
  hvcC: Uint8Array;
  data: Uint8Array;
  /** The size in the `ispe` property, before any crop or turn. */
  width: number;
  height: number;
  /** The payload of a `clap` property: the crop the file shows. */
  clap?: Uint8Array;
}

export interface Picture extends Coded {
  /** An `irot` property: degrees anticlockwise. */
  rotation?: 0 | 90 | 180 | 270;
  hidden?: boolean;
  /** The index of the picture this one is a thumbnail of. */
  thumbnailOf?: number;
}

const u16 = (n: number) => Buffer.from([n >> 8, n & 255]);
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const cat = (...parts: (Uint8Array | string)[]) =>
  Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : p)));
const box = (type: string, ...body: (Uint8Array | string)[]) => {
  const inner = cat(...body);
  return cat(u32(8 + inner.length), type, inner);
};
const full = (type: string, version: number, flags: number, ...body: (Uint8Array | string)[]) =>
  box(type, Buffer.from([version, 0, 0, flags]), ...body);

/** The primary picture of a file written by an encoder: its `hvcC`, coded bytes and `ispe` size. */
export function heifCoded(bytes: Uint8Array): Coded {
  const b = Buffer.from(bytes);
  const children = (start: number, end: number) => {
    const found: { type: string; start: number; end: number }[] = [];
    for (let at = start; at + 8 <= end; ) {
      const size = b.readUInt32BE(at);
      found.push({ type: b.toString("latin1", at + 4, at + 8), start: at + 8, end: at + size });
      at += size;
    }
    return found;
  };
  const meta = children(0, b.length).find((x) => x.type === "meta");
  if (!meta) throw new Error("no meta box");
  const inside = children(meta.start + 4, meta.end);
  const find = (name: string) => inside.find((x) => x.type === name);
  const id = b.readUInt16BE((find("pitm")?.start ?? 0) + 4);

  const iloc = find("iloc");
  if (!iloc) throw new Error("no iloc box");
  const version = b.readUInt8(iloc.start);
  const [offsetSize, lengthSize] = [
    b.readUInt8(iloc.start + 4) >> 4,
    b.readUInt8(iloc.start + 4) & 15,
  ];
  const baseSize = b.readUInt8(iloc.start + 5) >> 4;
  const read = (at: number, size: number) => (size === 0 ? 0 : b.readUIntBE(at, size));
  let at = iloc.start + 6;
  const count = b.readUInt16BE(at);
  at += 2;
  let data: Uint8Array | undefined;
  for (let i = 0; i < count; i++) {
    const item = b.readUInt16BE(at);
    at += 2 + (version > 0 ? 2 : 0) + 2;
    const base = read(at, baseSize);
    at += baseSize;
    const extents = b.readUInt16BE(at);
    at += 2;
    const parts: Uint8Array[] = [];
    for (let e = 0; e < extents; e++) {
      const offset = read(at, offsetSize);
      const length = read(at + offsetSize, lengthSize);
      at += offsetSize + lengthSize;
      parts.push(b.subarray(base + offset, base + offset + length));
    }
    if (item === id) data = cat(...parts);
  }
  if (!data) throw new Error("the primary picture has no data");

  const iprp = find("iprp");
  if (!iprp) throw new Error("no iprp box");
  const [ipco, ipma] = ["ipco", "ipma"].map((n) =>
    children(iprp.start, iprp.end).find((x) => x.type === n),
  );
  if (!ipco || !ipma) throw new Error("no properties");
  const properties = children(ipco.start, ipco.end);
  let pos = ipma.start + 8;
  let own: number[] = [];
  for (let i = 0; i < b.readUInt32BE(ipma.start + 4); i++) {
    const item = b.readUInt16BE(pos);
    const n = b.readUInt8(pos + 2);
    const list = [...b.subarray(pos + 3, pos + 3 + n)].map((x) => x & 127);
    pos += 3 + n;
    if (item === id) own = list;
  }
  const of = (type: string) => {
    const found = own.map((i) => properties[i - 1]).find((p) => p?.type === type);
    if (!found) return undefined;
    return b.subarray(found.start, found.end);
  };
  const hvcC = of("hvcC");
  const ispe = of("ispe");
  if (!hvcC || !ispe) throw new Error("the primary picture lacks hvcC or ispe");
  const clap = of("clap");
  return {
    hvcC: Uint8Array.from(hvcC),
    data: Uint8Array.from(data),
    width: ispe.readUInt32BE(4),
    height: ispe.readUInt32BE(8),
    ...(clap ? { clap: Uint8Array.from(clap) } : {}),
  };
}

/** A HEIF file of these pictures; the first is the primary one unless `options.primary` says. `exif` is a TIFF block. `gainMap` adds the `tmap` item that makes an HDR rendition of the first picture. */
export function buildHeif(
  pictures: Picture[],
  options: {
    primary?: number;
    exif?: Uint8Array;
    xmp?: string;
    brand?: string;
    gainMap?: boolean;
  } = {},
): Uint8Array {
  const brand = options.brand ?? "heic";
  const exifItem = options.exif ? pictures.length + 1 : 0;
  const xmpItem = options.xmp === undefined ? 0 : pictures.length + (options.exif ? 2 : 1);
  const exifData = options.exif ? cat(u32(0), options.exif) : undefined;
  const xmpData = options.xmp === undefined ? undefined : Buffer.from(options.xmp);
  const payloads = [
    ...pictures.map((p) => p.data),
    ...(exifData ? [exifData] : []),
    ...(xmpData ? [xmpData] : []),
    ...(options.gainMap ? [Buffer.alloc(62)] : []),
  ];
  const tmapItem = options.gainMap ? payloads.length : 0;

  const infe = (id: number, type: string, hidden: boolean, ...rest: string[]) =>
    full("infe", 2, hidden ? 1 : 0, u16(id), u16(0), type, ...rest);
  const items = [
    ...pictures.map((p, i) => infe(i + 1, "hvc1", p.hidden === true, "\0")),
    ...(exifData ? [infe(exifItem, "Exif", false, "\0")] : []),
    ...(xmpData ? [infe(xmpItem, "mime", false, "\0application/rdf+xml\0")] : []),
    ...(tmapItem ? [infe(tmapItem, "tmap", false, "\0")] : []),
  ];

  const properties: Buffer[] = [];
  const associations = pictures.map((p) => {
    const mine: number[] = [];
    const add = (property: Buffer, essential: boolean) => {
      properties.push(property);
      mine.push(properties.length | (essential ? 0x80 : 0));
    };
    add(box("hvcC", p.hvcC), true);
    add(full("ispe", 0, 0, u32(p.width), u32(p.height)), false);
    if (p.clap) add(box("clap", p.clap), true);
    if (p.rotation) add(box("irot", Buffer.from([(p.rotation / 90) & 3])), true);
    return mine;
  });
  const ipma = full(
    "ipma",
    0,
    0,
    u32(pictures.length + (tmapItem ? 1 : 0)),
    ...associations.map((list, i) => cat(u16(i + 1), Buffer.from([list.length, ...list]))),
    // The rendition is as large as the first picture, whose `ispe` is the second property.
    ...(tmapItem ? [cat(u16(tmapItem), Buffer.from([1, 2]))] : []),
  );

  const thumbnails = pictures.flatMap((p, i) =>
    p.thumbnailOf === undefined ? [] : [box("thmb", u16(i + 1), u16(1), u16(p.thumbnailOf + 1))],
  );
  const refs = [...thumbnails, ...(tmapItem ? [box("dimg", u16(tmapItem), u16(1), u16(1))] : [])];
  const iref = refs.length > 0 ? [full("iref", 0, 0, ...refs)] : [];

  const meta = (starts: number[]) =>
    full(
      "meta",
      0,
      0,
      full("hdlr", 0, 0, u32(0), "pict", Buffer.alloc(13)),
      full("pitm", 0, 0, u16((options.primary ?? 0) + 1)),
      full("iinf", 0, 0, u16(items.length), ...items),
      ...iref,
      full(
        "iloc",
        1,
        0,
        Buffer.from([0x44, 0x00]),
        u16(payloads.length),
        ...payloads.map((data, i) =>
          cat(u16(i + 1), u16(0), u16(0), u16(1), u32(starts[i] ?? 0), u32(data.length)),
        ),
      ),
      box("iprp", box("ipco", ...properties), ipma),
    );

  const ftyp = box("ftyp", brand, u32(0), "mif1", "heic");
  const head = ftyp.length + meta([]).length + 8;
  const starts: number[] = [];
  let next = head;
  for (const data of payloads) {
    starts.push(next);
    next += data.length;
  }
  return cat(ftyp, meta(starts), box("mdat", ...payloads));
}
