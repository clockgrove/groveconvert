import { type Limits } from "./limits.ts";
import { heifCodedSize, heifSize } from "./heif.ts";
import { refuse } from "./errors.ts";
import { tiffDirectories } from "./tiff.ts";

/** Memory an image takes for each of its pixels once decoded, measured. */
const DECODED = 9;

/** Memory each pixel of a page drawn for OCR takes at the peak, measured. */
const DRAWN = 20;

/** Size of an image's pixel as a page, in points: LiteParse takes images as 150 dpi. */
const POINTS_PER_PIXEL = 72 / 150;

/** Width and height from an image's header; undefined for a type without one or a header that does not read. */
export function imageSize(bytes: Uint8Array, mediaType: string): [number, number] | undefined {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    switch (mediaType) {
      case "image/png":
        return [v.getUint32(16), v.getUint32(20)];
      case "image/gif":
        return [v.getUint16(6, true), v.getUint16(8, true)];
      case "image/bmp":
        return v.getUint32(14, true) === 12
          ? [v.getUint16(18, true), v.getUint16(20, true)]
          : [Math.abs(v.getInt32(18, true)), Math.abs(v.getInt32(22, true))];
      case "image/webp":
        return webpSize(v);
      case "image/jpeg":
        return jpegSize(v);
      case "image/tiff":
        return tiffSize(v, bytes);
      case "image/heic":
      case "image/heif":
        return heifSize(bytes);
      default:
        return undefined;
    }
  } catch {
    return undefined;
  }
}

function jpegSize(v: DataView): [number, number] | undefined {
  for (let at = 2; ; ) {
    if (v.getUint8(at) !== 0xff) return undefined;
    const marker = v.getUint8(at + 1);
    if (marker === 0xff) {
      at++;
      continue;
    }
    // A start-of-frame marker, not a Huffman table, extension or arithmetic table.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return [v.getUint16(at + 7), v.getUint16(at + 5)];
    }
    if (marker === 0xda || marker === 0xd9) return undefined;
    at += 2 + v.getUint16(at + 2);
  }
}

function webpSize(v: DataView): [number, number] | undefined {
  const uint24 = (at: number) => v.getUint16(at, true) + (v.getUint8(at + 2) << 16);
  switch (v.getUint32(12)) {
    case 0x56503858: // VP8X
      return [uint24(24) + 1, uint24(27) + 1];
    case 0x5650384c: {
      // VP8L
      const bits = v.getUint32(21, true);
      return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    }
    case 0x56503820: // VP8
      return [v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff];
    default:
      return undefined;
  }
}

/** The largest page of the file. */
function tiffSize(v: DataView, bytes: Uint8Array): [number, number] | undefined {
  const little = v.getUint8(0) === 0x49;
  let best: [number, number] | undefined;
  for (const at of tiffDirectories(bytes, 1000) ?? []) {
    const size: [number, number] = [0, 0];
    for (let i = 0; i < v.getUint16(at, little); i++) {
      const entry = at + 2 + i * 12;
      const tag = v.getUint16(entry, little);
      if (tag !== 256 && tag !== 257) continue;
      const short = v.getUint16(entry + 2, little) === 3;
      size[tag - 256] = short ? v.getUint16(entry + 8, little) : v.getUint32(entry + 8, little);
    }
    if (!best || size[0] * size[1] > best[0] * best[1]) best = size;
  }
  return best;
}

/**
 * `wanted`, or the highest resolution at which the largest page still fits half of `maxMemoryMb`
 * while it is drawn and read; the other half is for the decoded source.
 */
export function fittingDpi(wanted: number, pageArea: number, limits: Limits): number {
  if (!(pageArea > 0)) return wanted;
  const pixels = (limits.maxMemoryMb * 1024 * 1024) / 2 / DRAWN;
  return Math.max(1, Math.min(wanted, Math.floor(72 * Math.sqrt(pixels / pageArea))));
}

/** Area in square points of the page an image becomes; 0 when its header does not tell. */
export function imagePageArea(bytes: Uint8Array, mediaType: string): number {
  const size = imageSize(bytes, mediaType);
  return size ? size[0] * size[1] * POINTS_PER_PIXEL ** 2 : 0;
}

/** Refuses an image that would take more than half of `maxMemoryMb` once decoded, however small its file is. */
export function refuseHugeImage(bytes: Uint8Array, mediaType: string, limits: Limits): void {
  // A HEIF picture is decoded whole and cropped after, so the guard takes its coded size.
  const size =
    mediaType === "image/heic" || mediaType === "image/heif"
      ? heifCodedSize(bytes)
      : imageSize(bytes, mediaType);
  if (size) refuseHugeSize(...size, limits);
}

/** `refuseHugeImage` for a size that is already known. */
export function refuseHugeSize(width: number, height: number, limits: Limits): void {
  const needed = Math.ceil((width * height * DECODED * 2) / (1024 * 1024));
  if (needed > limits.maxMemoryMb) {
    throw refuse(
      "maxMemoryMb",
      `Reading a ${width} x ${height} image needs about ${needed} MiB, more than the limit of ${limits.maxMemoryMb} MiB`,
    );
  }
}
