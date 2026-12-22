/** Most items, references and properties read from one file. */
const MOST = 10_000;

/** A top-level picture of a HEIF file, its size as shown (a turn of 90 or 270 degrees swaps width and height). */
export interface HeifPicture {
  id: number;
  width: number;
  height: number;
  primary: boolean;
}

interface Box {
  type: string;
  /** Where the contents start and end. */
  start: number;
  end: number;
}

interface Item {
  id: number;
  type: string;
  hidden: boolean;
  contentType: string;
}

interface Meta {
  primary: number | undefined;
  items: Item[];
  refs: { type: string; from: number; to: number[] }[];
  extents: Map<number, { method: number; offset: number; length: number }[]>;
  properties: Box[];
  associations: Map<number, number[]>;
  idat: Box | undefined;
}

const latin1 = (b: Uint8Array, at: number, end: number): string =>
  Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("latin1", at, end);

/** The boxes from `start` to `end`; stops at the first that does not fit. */
function boxes(b: Uint8Array, start: number, end: number): Box[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const found: Box[] = [];
  for (let at = start; at + 8 <= end && found.length < MOST; ) {
    let size = v.getUint32(at);
    let head = 8;
    if (size === 1) {
      if (at + 16 > end) break;
      const big = v.getBigUint64(at + 8);
      if (big > BigInt(end)) break;
      size = Number(big);
      head = 16;
    } else if (size === 0) size = end - at;
    if (size < head || at + size > end) break;
    found.push({ type: latin1(b, at + 4, at + 8), start: at + head, end: at + size });
    at += size;
  }
  return found;
}

/** The brand that names the file's use, from its first box. */
function majorBrand(b: Uint8Array): string | undefined {
  const [first] = boxes(b, 0, b.length);
  return first?.type === "ftyp" && first.end - first.start >= 8
    ? latin1(b, first.start, first.start + 4)
    : undefined;
}

/** "image/heic" or "image/heif" for a still picture in a HEIF container; undefined for AVIF, sequences and other files. */
export function heifType(bytes: Uint8Array): "image/heic" | "image/heif" | undefined {
  try {
    const brand = majorBrand(bytes);
    if (brand === "heic" || brand === "heix") return "image/heic";
    return brand === "mif1" ? "image/heif" : undefined;
  } catch {
    return undefined;
  }
}

function readMeta(b: Uint8Array): Meta | undefined {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const top = boxes(b, 0, b.length).find((x) => x.type === "meta");
  if (!top || top.end - top.start < 4) return undefined;
  const meta: Meta = {
    primary: undefined,
    items: [],
    refs: [],
    extents: new Map(),
    properties: [],
    associations: new Map(),
    idat: undefined,
  };
  let seenItems = false;
  for (const box of boxes(b, top.start + 4, top.end)) {
    const version = v.getUint8(box.start);
    const body = box.start + 4;
    switch (box.type) {
      case "pitm":
        meta.primary = version === 0 ? v.getUint16(body) : v.getUint32(body);
        break;
      case "iinf": {
        seenItems = true;
        const first = body + (version === 0 ? 2 : 4);
        for (const infe of boxes(b, first, box.end)) {
          if (infe.type !== "infe") continue;
          const iv = v.getUint8(infe.start);
          if (iv < 2) continue;
          let at = infe.start + 1;
          const flags = v.getUint8(at + 2);
          at += 3;
          const id = iv === 2 ? v.getUint16(at) : v.getUint32(at);
          at += iv === 2 ? 2 : 4;
          const type = latin1(b, at + 2, at + 6);
          at += 6;
          let contentType = "";
          if (type === "mime") {
            const nameEnd = b.indexOf(0, at);
            if (nameEnd >= 0 && nameEnd < infe.end) {
              const typeEnd = b.indexOf(0, nameEnd + 1);
              contentType = latin1(
                b,
                nameEnd + 1,
                typeEnd >= 0 && typeEnd < infe.end ? typeEnd : infe.end,
              );
            }
          }
          meta.items.push({ id, type, hidden: (flags & 1) === 1, contentType });
        }
        break;
      }
      case "iref": {
        for (const ref of boxes(b, body, box.end)) {
          const wide = version !== 0;
          const size = wide ? 4 : 2;
          let at = ref.start;
          const from = wide ? v.getUint32(at) : v.getUint16(at);
          const count = v.getUint16(at + size);
          at += size + 2;
          const to: number[] = [];
          for (let i = 0; i < count && at + size <= ref.end && i < MOST; i++, at += size) {
            to.push(wide ? v.getUint32(at) : v.getUint16(at));
          }
          meta.refs.push({ type: ref.type, from, to });
        }
        break;
      }
      case "iloc":
        try {
          readLocations(v, box, version, meta);
        } catch {
          // Where the data lies is needed for the metadata only, not for the pictures' sizes.
          meta.extents.clear();
        }
        break;
      case "idat":
        meta.idat = box;
        break;
      case "iprp":
        for (const inner of boxes(b, box.start, box.end)) {
          if (inner.type === "ipco") meta.properties = boxes(b, inner.start, inner.end);
          if (inner.type === "ipma") readAssociations(v, inner, meta);
        }
        break;
    }
  }
  return seenItems ? meta : undefined;
}

function readLocations(v: DataView, box: Box, version: number, meta: Meta): void {
  const sizes = v.getUint8(box.start + 4);
  const more = v.getUint8(box.start + 5);
  const offsetSize = sizes >> 4;
  const lengthSize = sizes & 15;
  const baseSize = more >> 4;
  const indexSize = version > 0 ? more & 15 : 0;
  let at = box.start + 6;
  const count = version < 2 ? v.getUint16(at) : v.getUint32(at);
  at += version < 2 ? 2 : 4;
  const number = (size: number): number => {
    if (size === 0) return 0;
    if (size !== 4 && size !== 8) throw new RangeError("unsupported size");
    if (at + size > box.end) throw new RangeError("past the box");
    const n = size === 4 ? v.getUint32(at) : Number(v.getBigUint64(at));
    at += size;
    return n;
  };
  // Counted over the whole file: with every size 0, an extent takes no bytes, so the box's length is no limit.
  let read = 0;
  for (let i = 0; i < count && i < MOST; i++) {
    const id = version < 2 ? v.getUint16(at) : v.getUint32(at);
    at += version < 2 ? 2 : 4;
    const method = version > 0 ? v.getUint16(at) & 15 : 0;
    if (version > 0) at += 2;
    const reference = v.getUint16(at);
    at += 2;
    const base = number(baseSize);
    const extentCount = v.getUint16(at);
    at += 2;
    const extents = [];
    for (let e = 0; e < extentCount; e++) {
      if (++read > MOST) throw new RangeError("too many extents");
      number(indexSize);
      const offset = number(offsetSize);
      const length = number(lengthSize);
      extents.push({ method, offset: base + offset, length });
    }
    if (reference === 0) meta.extents.set(id, extents);
  }
}

function readAssociations(v: DataView, box: Box, meta: Meta): void {
  const version = v.getUint8(box.start);
  const wide = (v.getUint8(box.start + 3) & 1) === 1;
  const count = v.getUint32(box.start + 4);
  let at = box.start + 8;
  for (let i = 0; i < count && i < MOST; i++) {
    const id = version < 1 ? v.getUint16(at) : v.getUint32(at);
    at += version < 1 ? 2 : 4;
    const n = v.getUint8(at++);
    const list: number[] = [];
    for (let k = 0; k < n; k++) {
      if (wide) {
        list.push(v.getUint16(at) & 0x7fff);
        at += 2;
      } else list.push(v.getUint8(at++) & 0x7f);
    }
    meta.associations.set(id, list);
  }
}

/** The properties of an item, in the order the file applies them. */
function propertiesOf(meta: Meta, id: number): Box[] {
  return (meta.associations.get(id) ?? []).flatMap((index) => meta.properties[index - 1] ?? []);
}

/** `tmap` is the recipe that makes an HDR rendition of a picture with its gain map, not a picture of its own. */
const isImage = (type: string): boolean => !["Exif", "mime", "uri ", "tmap"].includes(type);

function pictures(b: Uint8Array, meta: Meta): HeifPicture[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const covered = new Set<number>();
  const recipes = new Set(meta.items.filter((i) => i.type === "tmap").map((i) => i.id));
  for (const ref of meta.refs) {
    if (ref.type === "thmb" || ref.type === "auxl") covered.add(ref.from);
    if (ref.type === "dimg" && !recipes.has(ref.from)) {
      // The main picture is shown even when another is made from it.
      for (const id of ref.to) if (id !== meta.primary) covered.add(id);
    }
  }
  const found: HeifPicture[] = [];
  for (const item of meta.items) {
    if (!isImage(item.type) || item.hidden || covered.has(item.id)) continue;
    let width = 0;
    let height = 0;
    for (const property of propertiesOf(meta, item.id)) {
      const at = property.start;
      if (property.type === "ispe" && property.end - at >= 12) {
        width = v.getUint32(at + 4);
        height = v.getUint32(at + 8);
      } else if (property.type === "clap" && property.end - at >= 16) {
        // The clean aperture: a width and a height, each a fraction.
        const cropped = (n: number, d: number) => (d === 0 ? 0 : Math.round(n / d));
        width = cropped(v.getUint32(at), v.getUint32(at + 4)) || width;
        height = cropped(v.getUint32(at + 8), v.getUint32(at + 12)) || height;
      } else if (property.type === "irot" && property.end > at && (v.getUint8(at) & 1) === 1) {
        [width, height] = [height, width];
      }
    }
    if (width === 0 || height === 0) continue;
    found.push({ id: item.id, width, height, primary: item.id === meta.primary });
  }
  return found;
}

/** The top-level pictures in file order, sized after any crop and turn: not hidden, and not a thumbnail, alpha or depth plane, or tile of another; undefined when the file's index does not read. */
export function heifPictures(bytes: Uint8Array): HeifPicture[] | undefined {
  try {
    const meta = readMeta(bytes);
    return meta && pictures(bytes, meta);
  } catch {
    return undefined;
  }
}

/** The primary picture's width and height as shown. */
export function heifSize(bytes: Uint8Array): [number, number] | undefined {
  const primary = heifPictures(bytes)?.find((p) => p.primary);
  return primary && [primary.width, primary.height];
}

/** The primary picture's width and height as the decoder makes it: libheif decodes the whole coded picture (`ispe`) before it crops, so this is the coded size when it is larger than the shown one, and the shown size otherwise. */
export function heifCodedSize(bytes: Uint8Array): [number, number] | undefined {
  try {
    const meta = readMeta(bytes);
    if (!meta) return undefined;
    const shown = pictures(bytes, meta).find((p) => p.primary);
    if (!shown) return undefined;
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let coded: [number, number] = [shown.width, shown.height];
    for (const property of propertiesOf(meta, shown.id)) {
      if (property.type !== "ispe" || property.end - property.start < 12) continue;
      const width = v.getUint32(property.start + 4);
      const height = v.getUint32(property.start + 8);
      if (width * height > coded[0] * coded[1]) coded = [width, height];
    }
    return coded;
  } catch {
    return undefined;
  }
}

/** The bytes of an item, from file offsets or the `idat` box; never more than the file's own length. */
function itemData(b: Uint8Array, meta: Meta, id: number): Uint8Array | undefined {
  const parts: Uint8Array[] = [];
  let total = 0;
  for (const { method, offset, length } of meta.extents.get(id) ?? []) {
    const base = method === 1 ? meta.idat?.start : method === 0 ? 0 : undefined;
    if (base === undefined) return undefined;
    const end = method === 1 ? (meta.idat?.end ?? 0) : b.length;
    const from = base + offset;
    const to = length === 0 ? end : from + length;
    if (to > end || from > to) return undefined;
    total += to - from;
    if (total > b.length) return undefined;
    parts.push(b.subarray(from, to));
  }
  return parts.length === 0 ? undefined : Buffer.concat(parts);
}

/** The file's Exif block (a TIFF block, from its header on) and XMP packet, whole, whatever their length; undefined when the file's index does not read. */
export function heifMetadataBlocks(
  bytes: Uint8Array,
): { exif?: Uint8Array; xmp?: Uint8Array } | undefined {
  try {
    const meta = readMeta(bytes);
    if (!meta) return undefined;
    const blocks: { exif?: Uint8Array; xmp?: Uint8Array } = {};
    const exif = meta.items.find((i) => i.type === "Exif");
    const block = exif && itemData(bytes, meta, exif.id);
    if (block && block.length >= 4) {
      const skip = new DataView(block.buffer, block.byteOffset, block.byteLength).getUint32(0);
      if (4 + skip < block.length) blocks.exif = block.subarray(4 + skip);
    }
    const xmp = meta.items.find(
      (i) => i.type === "mime" && i.contentType === "application/rdf+xml",
    );
    const packet = xmp && itemData(bytes, meta, xmp.id);
    if (packet && packet.length > 0) blocks.xmp = packet;
    return blocks;
  } catch {
    return undefined;
  }
}
