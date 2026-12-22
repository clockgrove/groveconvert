import { heifType } from "./heif.ts";
import { imageSize } from "./image-size.ts";

/** What a file's header says, without decoding anything. */
export interface MediaHeader {
  /** The container, named as `detectMediaType` names it. An MP4 is `video/mp4` even if it holds only sound, unless its header says otherwise. */
  mediaType: string;
  /** An image's size in pixels. */
  width?: number;
  height?: number;
  /** The length of a WAV, MP4, M4A, MOV or 3GP. */
  durationS?: number;
}

/** What a type of file holds: "either" is sound with or without a picture, "other" is none of these. */
type Holds = "image" | "audio" | "video" | "either" | "other";

/** An image, audio or video file's type, size and length from its bytes; undefined for any other file, and for a type not listed in the documentation. */
export function readHeader(bytes: Uint8Array): MediaHeader | undefined {
  const found = identify(bytes);
  if (!found || found.holds === "other") return undefined;
  const { mediaType } = found;
  if (found.holds === "image") {
    const [width, height] = imageSize(bytes, mediaType) ?? [];
    return width && height ? { mediaType, width, height } : { mediaType };
  }
  const durationS =
    mediaType === "audio/wav" ? wavSeconds(bytes) : isIso(bytes) ? isoSeconds(bytes) : undefined;
  return durationS === undefined ? { mediaType } : { mediaType, durationS };
}

const latin1 = (b: Uint8Array, at: number, length: number): string =>
  Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("latin1", at, at + length);

/** Whether these bytes open an MPEG transport stream: a sync byte on each packet, with four more bytes before each on Blu-ray. */
function isTransportStream(b: Uint8Array): boolean {
  const packets = (at: number, size: number) => b[at] === 0x47 && b[at + size] === 0x47;
  return packets(0, 188) || packets(4, 192);
}

/** The boxes that open an MP4 or QuickTime file; older QuickTime files have no `ftyp`. */
const isIso = (b: Uint8Array): boolean =>
  /^(?:ftyp|moov|mdat|wide|free|skip|pnot)$/.test(latin1(b, 4, 4));

const asfVideo = "\xc0\xef\x19\xbc\x4d\x5b\xcf\x11\xa8\xfd\x00\x80\x5f\x5c\x44\x2b";
const asfAudio = "\x40\x9e\x69\xf8\x4d\x5b\xcf\x11\xa8\xfd\x00\x80\x5f\x5c\x44\x2b";

/** Tags to look past at the start of a sound file; real ones have one or two. */
const MOST_TAGS = 100;

/** The one place that knows how each type of media file starts. */
export function identify(b: Uint8Array): { mediaType: string; holds: Holds } | undefined {
  const is = (holds: Holds, mediaType: string) => ({ mediaType, holds });
  const starts = (...bytes: number[]) => bytes.every((v, i) => b[i] === v);
  const four = latin1(b, 0, 4);
  if (four === "RIFF" || four === "RF64") {
    const form = latin1(b, 8, 4);
    if (form === "WAVE") return is("audio", "audio/wav");
    if (form === "AVI ") return is("video", "video/x-msvideo");
    return form === "WEBP" ? is("image", "image/webp") : is("other", "application/octet-stream");
  }
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return is("image", "image/png");
  if (starts(0xff, 0xd8, 0xff)) return is("image", "image/jpeg");
  if (/^GIF8[79]a$/.test(latin1(b, 0, 6))) return is("image", "image/gif");
  if (/^(?:II[*+]\0|MM\0[*+])$/.test(four)) return is("image", "image/tiff");
  // Two letters are too few to go by: the size of the header that follows is one of these.
  if (latin1(b, 0, 2) === "BM" && [12, 40, 52, 56, 64, 108, 124].includes(b[14] ?? 0)) {
    return is("image", "image/bmp");
  }
  if (four === "%PDF") return is("other", "application/pdf");
  if (four === "fLaC") return is("audio", "audio/flac");
  if (four === "caff") return is("audio", "audio/x-caf");
  if (latin1(b, 0, 3) === "ID3") {
    // A tag that goes before MP3 most of all, but before AAC and FLAC too. Each byte of its length holds 7 bits.
    let at = 0;
    for (let i = 0; i < MOST_TAGS && latin1(b, at, 3) === "ID3"; i++) {
      at += 10 + [6, 7, 8, 9].reduce((n, j) => n * 128 + ((b[at + j] ?? 0) & 127), 0);
    }
    const after = latin1(b, at, 3) === "ID3" ? undefined : identify(b.subarray(at));
    return after?.holds === "audio" ? after : is("audio", "audio/mpeg");
  }
  if (latin1(b, 0, 5) === "#!AMR") return is("audio", "audio/amr");
  if (four === "FORM" && /^AIF[FC]$/.test(latin1(b, 8, 4))) return is("audio", "audio/aiff");
  if (four === "OggS") {
    return /theora|BBCD|OVP80/.test(latin1(b, 0, 512))
      ? is("video", "video/ogg")
      : is("audio", "audio/ogg");
  }
  if (latin1(b, 4, 4) === "ftyp") {
    const brand = latin1(b, 8, 4);
    if (/^M4[AB] /.test(brand)) return is("audio", "audio/mp4");
    const still = heifType(b);
    if (still) return is("image", still);
    // AVIF pictures and HEIC sequences use the same container.
    if (/^(?:hei|hev|mif|msf|avif|avis|jxl)/.test(brand)) return is("other", "image/heif");
    if (brand === "qt  ") return is("either", "video/quicktime");
    return is("either", brand.startsWith("3g") ? "video/3gpp" : "video/mp4");
  }
  if (isIso(b)) return is("either", "video/quicktime");
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) {
    return is("either", latin1(b, 0, 64).includes("webm") ? "video/webm" : "video/x-matroska");
  }
  if (starts(0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11)) {
    // Windows Media: the header lists the kind of each stream.
    const head = latin1(b, 0, 4096);
    if (head.includes(asfVideo)) return is("video", "video/x-ms-wmv");
    return head.includes(asfAudio) ? is("audio", "audio/x-ms-wma") : is("either", "video/x-ms-wmv");
  }
  if (latin1(b, 0, 3) === "FLV") return is("video", "video/x-flv");
  if (starts(0, 0, 1, 0xba) || starts(0, 0, 1, 0xb3)) return is("video", "video/mpeg");
  if (isTransportStream(b)) return is("video", "video/mp2t");
  if (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0) {
    const second = b[1] as number;
    if ((second & 0xf6) === 0xf0) return is("audio", "audio/aac");
    const layer = (second >> 1) & 3;
    const third = b[2] ?? 0xff;
    const valid = (second & 0x18) !== 0x08 && third >> 4 !== 15 && (third & 0x0c) !== 0x0c;
    if ((layer === 1 || layer === 2) && valid) return is("audio", "audio/mpeg");
  }
  return undefined;
}

const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

function wavSeconds(b: Uint8Array): number | undefined {
  const v = viewOf(b);
  let bytesPerSecond = 0;
  for (let at = 12; at + 8 <= b.length; ) {
    const size = v.getUint32(at + 4, true);
    const name = latin1(b, at, 4);
    if (name === "fmt " && at + 20 <= b.length) bytesPerSecond = v.getUint32(at + 16, true);
    if (name === "data") {
      // A recorder that was cut off, or that writes to a pipe, leaves the size at 0 or at its largest.
      return bytesPerSecond > 0 && size > 0 && size < 0xffffffff
        ? size / bytesPerSecond
        : undefined;
    }
    at += 8 + size + (size % 2);
  }
  return undefined;
}

/** The length in an MP4's movie header; undefined when it is not in these bytes, or is left at 0, as in a fragmented file. */
function isoSeconds(b: Uint8Array): number | undefined {
  const v = viewOf(b);
  /** Where a box's contents start and end, cut at the end of the bytes. */
  const find = (start: number, end: number, name: string): [number, number] | undefined => {
    for (let at = start; at + 8 <= end; ) {
      let size = v.getUint32(at);
      let head = 8;
      if (size === 1) {
        if (at + 16 > end) return undefined;
        size = Number(v.getBigUint64(at + 8));
        head = 16;
      } else if (size === 0) size = end - at;
      if (size < head) return undefined;
      if (latin1(b, at + 4, 4) === name) return [at + head, Math.min(at + size, end)];
      at += size;
    }
    return undefined;
  };
  const movie = find(0, b.length, "moov");
  const header = movie && find(...movie, "mvhd");
  if (!header) return undefined;
  const [at, end] = header;
  const long = b[at] === 1;
  if (at + (long ? 32 : 20) > end) return undefined;
  const timescale = v.getUint32(at + (long ? 20 : 12));
  const duration = long ? Number(v.getBigUint64(at + 24)) : v.getUint32(at + 16);
  const unknown = duration === 0 || duration === (long ? 2 ** 64 : 0xffffffff);
  return timescale > 0 && !unknown ? duration / timescale : undefined;
}
