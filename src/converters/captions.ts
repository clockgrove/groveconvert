import type { Paragraph, PhrasingContent, Root } from "mdast";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { Warning } from "../document.ts";
import { decodeText } from "../text.ts";

const CUES_PER_PAGE = 40;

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

const entities: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&nbsp;": "\u00A0",
  "&lrm;": "\u200E",
  "&rlm;": "\u200F",
};

/** Cue markup to plain text; a voice span `<v Name>` becomes the prefix `Name: `. */
function plain(raw: string): string {
  let text = raw.replace(/<v(?:\.[^\s>]*)?\s+([^>]*)>/g, (_, name: string) => `${name.trim()}: `);
  // Strip tags until none is left, so that removing one cannot join the pieces of another.
  for (let previous = ""; previous !== text; ) {
    previous = text;
    text = text.replace(/<\/?[a-zA-Z][^<>]*>|<\d{2}:\d{2}(?::\d{2})?\.\d{3}>/g, "");
  }
  return text.replace(/&(?:amp|lt|gt|nbsp|lrm|rlm);/g, (e) => entities[e] ?? e);
}

function paragraph(text: string): Paragraph {
  const children: PhrasingContent[] = [];
  text.split(/\r\n|\r|\n/).forEach((line, i) => {
    if (i > 0) children.push({ type: "break" });
    children.push({ type: "text", value: line });
  });
  return { type: "paragraph", children };
}

const isSrt = (input: ConverterInput) => input.mediaType === "application/x-subrip";

export const captionsConverter: Converter = {
  id: "captions",
  revision: "1",
  accepts: ["text/vtt", "application/x-subrip"],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  available: async () => true,
  async estimate(input): Promise<Estimate> {
    const cues = decodeText(input.bytes, input.hints.encoding)
      .split(/\r\n|\r|\n/)
      .filter((l) => l.includes("-->")).length;
    return {
      mediaType: input.mediaType,
      bytes: input.bytes.byteLength,
      pages: Math.max(1, Math.ceil(cues / CUES_PER_PAGE)),
      pagesExact: false,
    };
  },
  async convert(input): Promise<ConverterResult> {
    const { parseText } = await loadCaptions();
    const parsed = await parseText(decodeText(input.bytes, input.hints.encoding), {
      type: isSrt(input) ? "srt" : "vtt",
      strict: false,
      errors: true,
    });
    const book = new AnchorBook();
    const warnings: Warning[] = parsed.errors.map((e) => ({
      code: "caption_parse_error",
      message: `line ${e.line}: ${e.message}`,
    }));
    const tree: Root = { type: "root", children: [] };
    for (const cue of parsed.cues) {
      const text = plain(cue.text).trim();
      if (text === "") continue;
      const id = book.add({ startS: cue.startTime, endS: cue.endTime });
      tree.children.push(anchorBlock(paragraph(text), id));
    }
    const properties = { cueCount: parsed.cues.length };
    const title = parsed.metadata.Title;
    return {
      tree,
      metadata: { ...(typeof title === "string" && title ? { title } : {}), properties },
      anchors: book.list(),
      warnings,
      assets: [],
    };
  },
};
