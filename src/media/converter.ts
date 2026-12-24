import { createHash } from "node:crypto";
import type { Root } from "mdast";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, PriceQuote } from "../converter.ts";
import { spoken } from "../converters/captions.ts";
import type { Asset } from "../document.ts";
import { ConvertError } from "../errors.ts";
import {
  frameSettings,
  mediaRevision,
  probeMedia,
  type StretchOptions,
  type VideoFrameOptions,
  videoFrames,
} from "./decode.ts";
import type { MediaOptions } from "./ffmpeg.ts";
import { transcribe, type Transcriber } from "./transcript.ts";

const accepts = [
  "audio/wav",
  "audio/mpeg",
  "audio/mp4",
  "audio/aac",
  "audio/aiff",
  "audio/amr",
  "audio/flac",
  "audio/ogg",
  "audio/x-caf",
  "audio/x-ms-wma",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
  "video/x-msvideo",
  "video/x-ms-wmv",
  "video/x-flv",
  "video/mpeg",
  "video/mp2t",
  "video/ogg",
  "video/3gpp",
];

/** Part of the converter's revision; raise it when the document it builds changes. */
const REVISION = "1";

export interface TranscriptionConverterOptions {
  transcriber: Transcriber;
  ffmpeg?: MediaOptions["ffmpeg"];
  language?: string;
  /** Lists a video's frames as assets, for a call with `assets: true`. */
  frames?: Omit<VideoFrameOptions, keyof MediaOptions | keyof StretchOptions> | false;
}

function priceOf({ price }: Transcriber, durationS: number | undefined): PriceQuote | "unknown" {
  if (price === undefined || durationS === undefined) return "unknown";
  const { usdPerHour, source, read } = price;
  return { usd: Math.round((durationS / 3600) * usdPerHour * 1e6) / 1e6, source, read };
}

/** A converter for audio and video: pass it in `converters` and name it. `paid`, `leavesMachine` and `retention` are the transcriber's. Its revision and options cover the transcriber, `mediaRevision` and the settings here. */
export function transcriptionConverter(options: TranscriptionConverterOptions): Converter {
  const { transcriber, ffmpeg, language } = options;
  if (typeof transcriber?.transcribe !== "function") {
    throw new TypeError("transcriber must be a Transcriber, such as loadTranscriber returns");
  }
  const frames = options.frames ? frameSettings(options.frames) : undefined;
  const mediaOf = (input: ConverterInput): MediaOptions => ({
    ...(ffmpeg === undefined ? {} : { ffmpeg }),
    ...(input.signal ? { signal: input.signal } : {}),
    timeoutMs: input.limits.timeoutMs,
  });
  return {
    id: "transcription",
    revision: `${REVISION}-${mediaRevision}-${transcriber.revision}`,
    accepts,
    leavesMachine: transcriber.leavesMachine,
    ...(transcriber.retention ? { retention: transcriber.retention } : {}),
    paid: transcriber.paid,
    deterministic: false,
    options: {
      transcriber: transcriber.id,
      ...(transcriber.retention ? { retention: transcriber.retention } : {}),
      language: language ?? null,
      frames: frames ? { ...frames } : null,
    },
    available: async () => true,
    async estimate(input) {
      const about = await probeMedia({ bytes: input.bytes }, mediaOf(input)).catch((e) => {
        // A service that takes the file needs no FFmpeg, and can still say what the length is not.
        const noFfmpeg = e instanceof ConvertError && e.details.reason === "ffmpeg_missing";
        if (noFfmpeg && transcriber.transcribeFile) return undefined;
        throw e;
      });
      return {
        mediaType: input.mediaType,
        bytes: input.bytes.byteLength,
        pages: 1,
        pagesExact: false,
        ...(about?.durationS === undefined
          ? {}
          : { durationS: about.durationS, durationExact: about.durationExact }),
        ...(transcriber.transcribeFile ? { calls: 1 } : {}),
        ...(transcriber.paid ? { price: priceOf(transcriber, about?.durationS) } : {}),
      };
    },
    async convert(input) {
      const source = { bytes: input.bytes };
      const media = mediaOf(input);
      const said = language ?? input.hints.language;
      const transcript = await transcribe(source, {
        ...media,
        transcriber,
        maxBytes: input.limits.maxInflatedBytes,
        ...(said === undefined ? {} : { language: said }),
      });
      const book = new AnchorBook();
      const tree: Root = { type: "root", children: [] };
      for (const segment of transcript.segments) {
        const { startS, endS } = segment;
        tree.children.push(anchorBlock(spoken([segment]), book.add({ startS, endS })));
      }
      const assets: Asset[] = [];
      const assetBytes = new Map<string, Uint8Array>();
      if (frames && input.keepAssets && input.mediaType.startsWith("video/")) {
        const settings = {
          ...frames,
          maxBytes: Math.max(1, Math.min(frames.maxBytes, input.limits.maxInflatedBytes)),
        };
        for await (const frame of videoFrames(source, { ...media, ...settings })) {
          const { image, mediaType, startS, endS } = frame;
          const sha256 = createHash("sha256").update(image).digest("hex");
          const n = assets.length + 1;
          assets.push({
            id: `frame-${n}`,
            name: `frame-${n}${mediaType === "image/png" ? ".png" : ".jpg"}`,
            mediaType,
            byteLength: image.byteLength,
            sha256,
            anchor: book.add({ startS, endS }),
          });
          assetBytes.set(sha256, image);
        }
      }
      return {
        tree,
        metadata: transcript.language === undefined ? {} : { language: transcript.language },
        anchors: book.list(),
        warnings: transcript.warnings.map(({ code, message }) => ({ code, message })),
        assets,
        assetBytes,
      };
    },
  };
}
