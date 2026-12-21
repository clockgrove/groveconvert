import type { Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import { type AzureOptions, azureSettings, runAzure } from "../azure.ts";
import type { Converter, ConverterInput, ConverterResult } from "../converter.ts";
import { ConvertError, refuse } from "../errors.ts";
import { countPages } from "../hosted.ts";
import { captionsConverter } from "./captions.ts";

export interface AzureContentUnderstandingOptions extends AzureOptions {
  /** Override the prebuilt search analyzer chosen from the input media type. */
  analyzerId?: string;
}

const id = "azure-content-understanding";
const version = "api-version=2025-11-01";
const accepts = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/tiff",
  "audio/wav",
  "audio/mpeg",
  "video/mp4",
];

function analyzer(mediaType: string) {
  if (mediaType.startsWith("audio/")) return "prebuilt-audioSearch";
  if (mediaType.startsWith("video/")) return "prebuilt-videoSearch";
  return "prebuilt-documentSearch";
}

interface Span {
  offset: number;
  length: number;
}
interface TimeRange {
  startTimeMs: number;
  endTimeMs: number;
}
interface DocumentContent {
  kind: "document";
  markdown: string;
  startPageNumber: number;
  endPageNumber: number;
  pages?: { pageNumber: number; spans?: Span[] }[];
}
interface MediaContent extends TimeRange {
  kind: "audioVisual";
  markdown?: string;
  segments?: (TimeRange & { span: Span })[];
  transcriptPhrases?: (TimeRange & { text: string; span?: Span })[];
}
interface Analysis {
  contents: (DocumentContent | MediaContent)[];
}

function intersects(block: RootContent, span: Span) {
  const start = block.position?.start.offset ?? 0;
  const end = block.position?.end.offset ?? 0;
  return span.offset < end && span.offset + span.length > start;
}

function overlaps(a: TimeRange, b: TimeRange) {
  return a.startTimeMs < b.endTimeMs && b.startTimeMs < a.endTimeMs;
}

interface MediaBlock {
  block: RootContent;
  cue?: TimeRange;
  start?: number;
}

async function mapMedia(
  content: MediaContent,
  blocks: RootContent[],
  input: ConverterInput,
  time: (range: TimeRange) => string,
) {
  const segments = content.segments ?? [];
  const related = (range: TimeRange) => segments.filter((s) => overlaps(s, range)).map(time);
  const rows: MediaBlock[] = [];
  let hasCues = false;
  for (const block of blocks) {
    if (block.type === "code" && /^WEBVTT\b/.test(block.value)) {
      // Azure uses <Speaker 1> in place of WebVTT voice tags.
      const vtt = block.value.replace(/^<(Speaker \d+)>/gm, "<v $1>");
      const captions = await captionsConverter.convert({
        ...input,
        bytes: Buffer.from(vtt),
        mediaType: "text/vtt",
        hints: {},
      });
      const anchors = new Map(captions.anchors.map((a) => [a.id, a]));
      for (const paragraph of captions.tree.children) {
        const anchor = anchors.get(paragraph.data?.anchors?.[0] ?? "");
        if (anchor?.startS === undefined) throw new Error("Missing cue time");
        const cue = { startTimeMs: anchor.startS * 1000, endTimeMs: anchor.endS * 1000 };
        paragraph.data = {};
        rows.push({
          block: anchorBlock(paragraph, ...related(cue), time(cue)),
          cue,
          start: cue.startTimeMs,
        });
        hasCues = true;
      }
      if (captions.tree.children.length) continue;
    }
    rows.push({
      block: anchorBlock(block, ...segments.filter((s) => intersects(block, s.span)).map(time)),
    });
  }
  const missing: { block: RootContent; start: number }[] = [];
  let cursor = 0;
  let offset = 0;
  for (const phrase of content.transcriptPhrases ?? []) {
    const anchor = time(phrase);
    let found = false;
    for (let i = cursor; i < rows.length; i++) {
      const row = rows[i]!;
      const { block, cue } = row;
      if (cue) {
        if (!overlaps(cue, phrase)) continue;
      } else if (phrase.span) {
        if (!intersects(block, phrase.span)) continue;
      } else if (hasCues || block.type !== "paragraph") continue;
      if (cue || !phrase.span) {
        if (block.type !== "paragraph") continue;
        const text = block.children.map((c) => (c.type === "text" ? c.value : " ")).join("");
        const speech = cue ? text.replace(/^Speaker \d+: /, "") : text;
        const index = speech.indexOf(phrase.text, i === cursor ? offset : 0);
        if (index === -1) continue;
        offset = index + phrase.text.length;
      } else {
        offset = phrase.span.offset + phrase.span.length - (block.position?.start.offset ?? 0);
      }
      anchorBlock(block, anchor);
      row.start ??= phrase.startTimeMs;
      cursor = i;
      found = true;
      break;
    }
    if (!found) {
      missing.push({
        block: anchorBlock(
          { type: "paragraph", children: [{ type: "text", value: phrase.text }] },
          anchor,
          ...related(phrase),
        ),
        start: phrase.startTimeMs,
      });
    }
  }
  const output: RootContent[] = [];
  let next = 0;
  const last = rows.findLastIndex((r) => r.start !== undefined);
  for (const [i, { block, start }] of rows.entries()) {
    while (start !== undefined && next < missing.length && missing[next]!.start < start)
      output.push(missing[next++]!.block);
    if (!block.data?.anchors?.length) anchorBlock(block, time(content));
    output.push(block);
    if (i === last) while (next < missing.length) output.push(missing[next++]!.block);
  }
  if (last < 0) for (const row of missing) output.push(row.block);
  return output;
}

async function mapAnalysis(result: Analysis, input: ConverterInput): Promise<ConverterResult> {
  const { maxPages } = input.limits;
  const tree: Root = { type: "root", children: [] };
  const book = new AnchorBook();
  let pageCount = 0;
  const page = (n: number) => {
    if (!Number.isSafeInteger(n) || n < 1) throw new Error("Invalid page");
    if (n > maxPages) throw refuse("maxPages", "Azure result exceeds the page limit");
    pageCount = Math.max(pageCount, n);
    return book.add({ page: n });
  };
  const time = ({ startTimeMs, endTimeMs }: TimeRange) => {
    if (
      !Number.isFinite(startTimeMs) ||
      !Number.isFinite(endTimeMs) ||
      startTimeMs < 0 ||
      endTimeMs < startTimeMs
    )
      throw new Error("Invalid time");
    return book.add({ startS: startTimeMs / 1000, endS: endTimeMs / 1000 });
  };
  for (const content of result.contents) {
    const ranges: { span: Span; anchor: string }[] = [];
    const markdown = content.markdown ?? "";
    const blocks = fromMarkdown(markdown, {
      extensions: [gfm()],
      mdastExtensions: [gfmFromMarkdown()],
    }).children;
    if (content.kind === "document") {
      const pages = new Set([page(content.startPageNumber)]);
      for (const p of content.pages ?? []) {
        const anchor = page(p.pageNumber);
        pages.add(anchor);
        for (const span of p.spans ?? []) ranges.push({ span, anchor });
      }
      pages.add(page(content.endPageNumber));
      if (!ranges.length) {
        for (const anchor of pages)
          ranges.push({ span: { offset: 0, length: markdown.length }, anchor });
      }
    } else {
      const media = await mapMedia(content, blocks, input, time);
      for (const block of media) tree.children.push(block);
      continue;
    }
    for (const block of blocks) {
      const ids = ranges.filter(({ span }) => intersects(block, span)).map((r) => r.anchor);
      tree.children.push(anchorBlock(block, ...ids));
    }
  }
  return {
    tree,
    anchors: book.list(),
    metadata: pageCount ? { pageCount } : {},
    assets: [],
    warnings: [],
  };
}

export function azureContentUnderstandingConverter(
  options: AzureContentUnderstandingOptions,
): Converter {
  const settings = azureSettings(id, options);
  const { analyzerId } = options;
  if (
    analyzerId !== undefined &&
    (typeof analyzerId !== "string" || !/^[a-zA-Z0-9._-]{1,64}$/.test(analyzerId))
  ) {
    throw new ConvertError("invalid_input", "Invalid Azure analyzerId", {
      converter: id,
      option: "analyzerId",
    });
  }
  return {
    id,
    revision: "1",
    accepts,
    leavesMachine: true,
    paid: true,
    deterministic: false,
    retention: settings.options.retention,
    options: { ...settings.options, analyzerId },
    async available() {
      return true;
    },
    async estimate(input) {
      const { mediaType, bytes } = input;
      const pages =
        mediaType === "image/tiff" ||
        mediaType.startsWith("audio/") ||
        mediaType.startsWith("video/")
          ? { pages: 1, pagesExact: false }
          : await countPages(input);
      return {
        mediaType,
        bytes: bytes.byteLength,
        ...pages,
        calls: settings.options.operationId ? 1 : 2,
        price: "unknown",
      };
    },
    async convert(input) {
      return runAzure<Analysis>(settings, input, ({ endpoint, key, fetch }) => {
        const base = endpoint + "/contentunderstanding";
        const headers = { "Ocp-Apim-Subscription-Key": key };
        return {
          async submit() {
            const model = analyzerId ?? analyzer(input.mediaType);
            const response = await fetch(
              `${base}/analyzers/${model}:analyzeBinary?${version}&stringEncoding=utf16`,
              {
                method: "POST",
                headers: { ...headers, "content-type": input.mediaType },
                body: Buffer.from(input.bytes),
              },
            );
            if (response.status !== 202) throw { status: response.status };
            return {
              location: response.headers.get("operation-location"),
              retryAfter: response.headers.get("retry-after"),
            };
          },
          async poll(operationId) {
            const response = await fetch(`${base}/analyzerResults/${operationId}?${version}`, {
              headers,
            });
            if (!response.ok) throw { status: response.status };
            const body = (await response.json()) as { status: string; result?: Analysis };
            return {
              status: body.status.replace(/^./, (c) => c.toLowerCase()),
              result: body.result,
              retryAfter: response.headers.get("retry-after"),
            };
          },
          finish: (result) => mapAnalysis(result, input),
        };
      });
    },
  };
}
