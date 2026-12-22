import { identify } from "../header.ts";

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
  const holds = identify(head.subarray(0, mediaHeadBytes))?.holds;
  if (holds === undefined) return named;
  if (holds === "either") return named ?? "video";
  return holds === "audio" || holds === "video" ? holds : undefined;
}

/** Whether these bytes open an MPEG transport or program stream. */
export function isMpegStream(b: Uint8Array): boolean {
  const type = identify(b)?.mediaType;
  return type === "video/mp2t" || (type === "video/mpeg" && b[3] === 0xba);
}
