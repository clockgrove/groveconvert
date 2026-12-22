import { decodeNamedCharacterReference } from "decode-named-character-reference";
import { decodeNumericCharacterReference } from "micromark-util-decode-numeric-character-reference";
import { ConvertError } from "./errors.ts";

// media-captions ships declarations with extensionless relative imports, which nodenext cannot
// follow, so the shape used here is declared locally (see dist/types/parse/types.d.ts).
interface ParsedCaptions {
  metadata: Record<string, unknown>;
  cues: { startTime: number; endTime: number; text: string }[];
  errors: { line: number; message: string }[];
}
interface CaptionsModule {
  parseText(
    text: string,
    options: { type: "vtt" | "srt"; strict: boolean; errors: boolean },
  ): Promise<ParsedCaptions>;
}
const loadCaptions = async (): Promise<CaptionsModule> =>
  (await import("media-captions")) as unknown as CaptionsModule;

export type CaptionType = "vtt" | "srt";

/** What one voice says in a cue, as plain text; no `speaker` when the cue does not name one. */
interface Voice {
  speaker?: string;
  text: string;
}

export interface Cue {
  startS: number;
  endS: number;
  voices: Voice[];
}

export interface Captions {
  /** Every cue with text, without the lines that a rolling caption repeats. */
  cues: Cue[];
  /** Cues in the file, with or without text. */
  cueCount: number;
  title?: string;
  warnings: { code: string; message: string }[];
}

/** Character references, by name or number, as the characters they stand for; each is read once. */
export function decodeReferences(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,31}));/g,
    (whole, decimal?: string, hex?: string, name?: string) => {
      if (name !== undefined) return decodeNamedCharacterReference(name) || whole;
      return decodeNumericCharacterReference((decimal ?? hex) as string, decimal ? 10 : 16);
    },
  );
}

/** Cue markup to plain text. */
function plain(raw: string): string {
  let text = raw;
  // Strip tags until none is left, so that removing one cannot join the pieces of another.
  for (let previous = ""; previous !== text; ) {
    previous = text;
    text = text.replace(/<\/?[a-zA-Z][^<>]*>|<\d{2}:\d{2}(?::\d{2})?\.\d{3}>/g, "");
  }
  return decodeReferences(text).trim();
}

/** The voices of a cue, each from its span `<v Name>`. */
function voicesOf(raw: string): Voice[] {
  // Splitting on a pattern with one group gives text, name, text, name, text.
  const [lead = "", ...spans] = raw.split(/<v(?:\.[^\s>]*)?\s+([^>]*)>/);
  const voices: Voice[] = [{ text: plain(lead) }];
  for (let i = 0; i < spans.length; i += 2) {
    const speaker = plain(spans[i] as string);
    voices.push({ ...(speaker === "" ? {} : { speaker }), text: plain(spans[i + 1] ?? "") });
  }
  return voices.filter((v) => v.text !== "");
}

const lineBreak = /\r\n|\r|\n/;
/** The lines of a cue that a rolling caption moves up into the next one. */
const linesOf = (text = ""): string[] =>
  text
    .split(lineBreak)
    .map((l) => l.trim())
    .filter((l) => l !== "");

/** A cue without the lines it starts with that already ended the cue before. */
function withoutRepeat(text: string, previous: string | undefined): string {
  const lines = linesOf(text);
  const before = linesOf(previous);
  for (let n = Math.min(lines.length, before.length); n > 0; n--) {
    if (before.slice(-n).every((line, i) => line === lines[i])) return lines.slice(n).join("\n");
  }
  return lines.join("\n");
}

/**
 * Whether the captions roll, as automatic captions do: each cue shows the last line again above the
 * new one. A person's captions repeat a line now and then, so most cues have to.
 */
function isRolling(texts: string[]): boolean {
  const cues = texts.filter((t) => t !== "");
  const repeats = cues.filter(
    (t, i) => i > 0 && withoutRepeat(t, cues[i - 1]) !== linesOf(t).join("\n"),
  );
  return cues.length > 3 && repeats.length * 2 > cues.length;
}

/** Whether a text opens as WebVTT. */
const isVtt = (text: string): boolean => /^\uFEFF?WEBVTT(?:\s|$)/.test(text);

/** An entry of a Podcasting 2.0 JSON transcript that has its times and its text. */
interface TranscriptEntry {
  speaker?: unknown;
  startTime: number;
  endTime: number;
  body: string;
}

const isEntry = (e: unknown): e is TranscriptEntry => {
  const { startTime, endTime, body } = (e ?? {}) as Partial<TranscriptEntry>;
  return (
    typeof startTime === "number" &&
    typeof endTime === "number" &&
    startTime >= 0 &&
    endTime >= startTime &&
    typeof body === "string" &&
    body.trim() !== ""
  );
};

/** Reads a Podcasting 2.0 transcript, told by its shape; undefined for any other JSON or text. */
export function readJsonTranscript(text: string): Captions | undefined {
  if (!/^\uFEFF?\s*\{/.test(text) || !/"segments"/.test(text) || !/"startTime"/.test(text)) return;
  let segments: unknown;
  try {
    ({ segments } = JSON.parse(text.replace(/^\uFEFF/, "")) as { segments?: unknown });
  } catch {
    return;
  }
  if (!Array.isArray(segments) || !segments.some(isEntry)) return;
  const cues: Cue[] = [];
  const warnings: Captions["warnings"] = [];
  for (const [i, entry] of segments.entries()) {
    if (isEntry(entry)) {
      const speaker = typeof entry.speaker === "string" ? entry.speaker.trim() : "";
      const voice = { ...(speaker === "" ? {} : { speaker }), text: entry.body.trim() };
      cues.push({ startS: entry.startTime, endS: entry.endTime, voices: [voice] });
    } else {
      warnings.push({
        code: "caption_parse_error",
        message: `segment ${i + 1}: no text, or no start and end time in order`,
      });
    }
  }
  return { cues, cueCount: segments.length, warnings };
}

/** Reads captions. Throws `convert_failed` for text that is not captions; an empty file has no cues. */
export async function readCaptions(text: string, type?: CaptionType): Promise<Captions> {
  const transcript = type === undefined ? readJsonTranscript(text) : undefined;
  if (transcript) return transcript;
  const { parseText } = await loadCaptions();
  const vtt = isVtt(text);
  const parsed = await parseText(text, {
    type: type ?? (vtt ? "vtt" : "srt"),
    strict: false,
    errors: true,
  });
  if (parsed.cues.length === 0 && !vtt && text.replace(/^\uFEFF/, "").trim() !== "") {
    throw new ConvertError("convert_failed", "The text holds no captions", {
      reason: "not_captions",
    });
  }
  const voices = parsed.cues.map((cue) => voicesOf(cue.text));
  const texts = voices.map((v) => v.map(({ text }) => text).join("\n"));
  if (isRolling(texts)) {
    for (const [i, own] of voices.entries()) {
      if (own.some((v) => v.speaker !== undefined)) continue;
      const kept = withoutRepeat(texts[i] as string, texts[i - 1]);
      voices[i] = kept === "" ? [] : [{ text: kept }];
    }
  }
  const title = parsed.metadata.Title;
  return {
    cues: parsed.cues
      .map(({ startTime, endTime }, i) => ({
        startS: startTime,
        endS: endTime,
        voices: voices[i] as Voice[],
      }))
      .filter((cue) => cue.voices.length > 0),
    cueCount: parsed.cues.length,
    ...(typeof title === "string" && title !== "" ? { title } : {}),
    warnings: parsed.errors.map((e) => ({
      code: "caption_parse_error",
      message: `line ${e.line}: ${e.message}`,
    })),
  };
}
