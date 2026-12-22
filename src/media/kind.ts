/** The most bytes of a file's start that `mediaKind` reads. */
export const mediaHeadBytes = 4096;

const audio = new Set("wav mp3 flac ogg oga opus m4a m4b aac wma aif aiff mka caf amr".split(" "));
const video = new Set("mp4 m4v mov mkv webm avi wmv mpg mpeg m2ts 3gp 3g2 flv ogv".split(" "));
/** Names that MPEG transport streams share with TypeScript modules. */
const ambiguous = new Set(["ts", "mts"]);

/**
 * Whether a file is audio or video, by its first bytes, else its name. "unsure" comes only without `head`,
 * for a name that is not enough, such as `clip.ts`: ask again with the file's first `mediaHeadBytes`.
 */
export function mediaKind(name: string, head: Uint8Array): "audio" | "video" | undefined;
export function mediaKind(
  name: string,
  head?: Uint8Array,
): "audio" | "video" | "unsure" | undefined;
export function mediaKind(
  name: string,
  head?: Uint8Array,
): "audio" | "video" | "unsure" | undefined {
  const extension = /\.([^./\\]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
  const named = audio.has(extension) ? "audio" : video.has(extension) ? "video" : undefined;
  if (head === undefined) return ambiguous.has(extension) ? "unsure" : named;
  const found = byBytes(head.subarray(0, mediaHeadBytes));
  if (found === "either") return named ?? "video";
  if (found === "neither") return undefined;
  if (found === "transport") return "video";
  return found ?? named;
}

/** Whether these bytes open an MPEG transport stream: a sync byte on each packet, with four more bytes before each on Blu-ray. */
function isTransportStream(b: Uint8Array): boolean {
  const packets = (at: number, size: number) => b[at] === 0x47 && b[at + size] === 0x47;
  return packets(0, 188) || packets(4, 192);
}

/** Whether these bytes open an MPEG transport or program stream. */
export function isMpegStream(b: Uint8Array): boolean {
  return isTransportStream(b) || (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0xba);
}

/** "either" for a container that holds sound with or without a picture, "neither" for a picture or document. */
function byBytes(
  b: Uint8Array,
): "audio" | "video" | "either" | "neither" | "transport" | undefined {
  const text = (at: number, length: number) =>
    Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("latin1", at, at + length);
  const starts = (...bytes: number[]) => bytes.every((v, i) => b[i] === v);
  const four = text(0, 4);
  if (four === "RIFF" || four === "RF64") {
    const form = text(8, 4);
    return form === "WAVE" ? "audio" : form === "AVI " ? "video" : "neither";
  }
  if (four === "fLaC" || four === "caff" || text(0, 3) === "ID3" || text(0, 5) === "#!AMR") {
    return "audio";
  }
  if (four === "FORM" && /^AIF[FC]$/.test(text(8, 4))) return "audio";
  if (four === "OggS") return /theora|BBCD|OVP80/.test(text(0, 512)) ? "video" : "audio";
  if (text(4, 4) === "ftyp") {
    const brand = text(8, 4);
    if (/^M4[AB] /.test(brand)) return "audio";
    // HEIC and AVIF pictures use the same container.
    return /^(?:hei|hev|mif|msf|avif|avis|jxl)/.test(brand) ? "neither" : "either";
  }
  if (/^(?:moov|mdat|wide|free|skip)$/.test(text(4, 4))) return "either";
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) return "either";
  if (starts(0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11)) return "either";
  if (text(0, 3) === "FLV") return "video";
  if (starts(0, 0, 1, 0xba) || starts(0, 0, 1, 0xb3)) return "video";
  if (isTransportStream(b)) return "transport";
  if (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0) {
    const second = b[1] as number;
    if ((second & 0xf6) === 0xf0) return "audio"; // AAC
    const layer = (second >> 1) & 3;
    const third = b[2] ?? 0xff;
    const valid = (second & 0x18) !== 0x08 && third >> 4 !== 15 && (third & 0x0c) !== 0x0c;
    if ((layer === 1 || layer === 2) && valid) return "audio";
  }
  if (text(0, 5) === "%PDF-" || starts(0x89, 0x50, 0x4e, 0x47) || starts(0xff, 0xd8, 0xff)) {
    return "neither";
  }
  return undefined;
}
