import type { Paragraph, PhrasingContent, Root } from "mdast";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import { type Captions, readCaptions } from "../captions.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import { decodeText } from "../text.ts";

const CUES_PER_PAGE = 40;

/** Spoken text as a paragraph, after the speaker's name when there is one. */
export function spoken(said: readonly { speaker?: string; text: string }[]): Paragraph {
  const children: PhrasingContent[] = [];
  for (const { speaker, text } of said) {
    const lines = `${speaker === undefined ? "" : `${speaker}: `}${text}`.split(/\r\n|\r|\n/);
    for (const line of lines) {
      if (children.length > 0) children.push({ type: "break" });
      children.push({ type: "text", value: line });
    }
  }
  return { type: "paragraph", children };
}

/** A block for each cue, anchored to its times. */
export function captionsResult({ cues, cueCount, title, warnings }: Captions): ConverterResult {
  const book = new AnchorBook();
  const tree: Root = { type: "root", children: [] };
  for (const { startS, endS, voices } of cues) {
    tree.children.push(anchorBlock(spoken(voices), book.add({ startS, endS })));
  }
  return {
    tree,
    metadata: { ...(title === undefined ? {} : { title }), properties: { cueCount } },
    anchors: book.list(),
    warnings,
    assets: [],
  };
}

const isSrt = (input: ConverterInput) => input.mediaType === "application/x-subrip";

export const captionsConverter: Converter = {
  id: "captions",
  revision: "3",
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
    const text = decodeText(input.bytes, input.hints.encoding);
    return captionsResult(await readCaptions(text, isSrt(input) ? "srt" : "vtt"));
  },
};
