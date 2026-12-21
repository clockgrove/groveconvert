import type { Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import { type AzureOptions, azureSettings, runAzure } from "../azure.ts";
import type { Converter, ConverterResult } from "../converter.ts";
import { ConvertError, refuse } from "../errors.ts";
import { countPages } from "../hosted.ts";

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

function mapAnalysis(result: Analysis, maxPages: number): ConverterResult {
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
      const segments = content.segments ?? [];
      for (const segment of segments) ranges.push({ span: segment.span, anchor: time(segment) });
      let cursor = 0;
      for (const phrase of content.transcriptPhrases ?? []) {
        const anchor = time(phrase);
        const offset = phrase.span?.offset ?? markdown.indexOf(phrase.text, cursor);
        if (phrase.span && markdown.length) {
          ranges.push({ span: phrase.span, anchor });
          cursor = phrase.span.offset + phrase.span.length;
        } else if (offset >= 0) {
          ranges.push({ span: { offset, length: phrase.text.length }, anchor });
          cursor = offset + phrase.text.length;
        } else {
          const related = segments.filter(
            (s) => s.startTimeMs < phrase.endTimeMs && s.endTimeMs > phrase.startTimeMs,
          );
          tree.children.push(
            anchorBlock(
              { type: "paragraph", children: [{ type: "text", value: phrase.text }] },
              anchor,
              ...related.map(time),
            ),
          );
        }
      }
    }
    for (const block of blocks) {
      const start = block.position?.start.offset ?? 0;
      const end = block.position?.end.offset ?? markdown.length;
      const ids = ranges
        .filter(({ span }) => span.offset < end && span.offset + span.length > start)
        .map((r) => r.anchor);
      if (ids.length === 0 && content.kind === "audioVisual") ids.push(time(content));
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
    (typeof analyzerId !== "string" || !/^[a-zA-Z0-9_-]+$/.test(analyzerId))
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
        mediaType.startsWith("audio/") || mediaType.startsWith("video/")
          ? { pages: 1, pagesExact: false }
          : await countPages(input);
      return { mediaType, bytes: bytes.byteLength, ...pages, calls: 1, price: "unknown" };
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
          finish: (result) => mapAnalysis(result, input.limits.maxPages),
        };
      });
    },
  };
}
