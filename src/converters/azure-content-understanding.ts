import { createHash } from "node:crypto";
import type { Paragraph, PhrasingContent, Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { AnchorBook, anchorBlock, generatedBlock } from "../anchors.ts";
import { assetOverLimit } from "../asset-limits.ts";
import { type AzureError, type AzureOptions, azureSettings, runAzure } from "../azure.ts";
import type { Converter, ConverterInput, ConverterResult } from "../converter.ts";
import type { Asset, DocumentMetadata, Warning } from "../document.ts";
import { ConvertError, refuse } from "../errors.ts";
import { countPages } from "../hosted.ts";
import { captionsConverter } from "./captions.ts";

export interface AzureContentUnderstandingOptions extends AzureOptions {
  /** Override the prebuilt analyzer chosen from the input media type. */
  analyzerId?: string;
  /**
   * Which key frames of a video become assets when `convert` is given `assets: true`. "scenes" (the default)
   * takes one after each cut, and one every 10 seconds between cuts; "all" takes every one.
   */
  keyFrames?: "scenes" | "all";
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

/** The error in a refused reply, when it has one. */
async function errorOf(response: Response): Promise<AzureError | undefined> {
  const body = (await response.json().catch(() => undefined)) as { error?: AzureError } | undefined;
  return body?.error;
}

interface Span {
  offset: number;
  length: number;
}
interface TimeRange {
  startTimeMs: number;
  endTimeMs: number;
}
interface Field {
  type?: string;
  valueArray?: Field[];
  valueObject?: Record<string, Field>;
  [value: string]: unknown;
}
interface Content {
  fields?: Record<string, Field>;
}
interface DocumentContent extends Content {
  kind: "document";
  markdown: string;
  startPageNumber: number;
  endPageNumber: number;
  pages?: { pageNumber: number; spans?: Span[] }[];
}
interface MediaContent extends Content, TimeRange {
  kind: "audioVisual";
  markdown?: string;
  width?: number;
  height?: number;
  /** The service writes the first; its reference names the second. */
  KeyFrameTimesMs?: number[];
  keyFrameTimesMs?: number[];
  cameraShotTimesMs?: number[];
  segments?: (TimeRange & { span: Span })[];
  transcriptPhrases?: (TimeRange & { text: string; span?: Span; locale?: string })[];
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

type Scalar = string | number | boolean;

/** The one value of a field that is not a list or an object: `valueString`, `valueDate`, `valueNumber`… */
function scalarOf(field: Field): Scalar | undefined {
  for (const [key, value] of Object.entries(field)) {
    if (!key.startsWith("value")) continue;
    if (typeof value === "string") {
      const text = value.replace(/\s+/g, " ").trim();
      if (text !== "") return text;
    } else if (typeof value === "number" || typeof value === "boolean") return value;
  }
}

/** A field's value as text: list items apart by commas, an object as `Name: value` pairs. */
function fieldText(field: Field): string {
  const all = (texts: string[], gap: string) => texts.filter((t) => t !== "").join(gap);
  if (field.valueArray) {
    const nested = field.valueArray.some((f) => f.valueObject);
    return all(field.valueArray.map(fieldText), nested ? "; " : ", ");
  }
  if (field.valueObject) {
    const pairs = Object.entries(field.valueObject).map(([name, f]) => [name, fieldText(f)]);
    return all(
      pairs.map(([name, text]) => (text ? `${name}: ${text}` : "")),
      ", ",
    );
  }
  const value = scalarOf(field);
  if (value !== undefined) return String(value);
  return field.valueJson == null || typeof field.valueJson === "string"
    ? ""
    : JSON.stringify(field.valueJson);
}

/** What the analyzer's model wrote: the summary in italics, then each other field as `Name: value`. */
function fieldBlocks(fields: Record<string, Field>): Paragraph[] {
  const blocks: Paragraph[] = [];
  for (const [name, field] of Object.entries(fields)) {
    const text = fieldText(field);
    if (text === "") continue;
    const summary = name === "Summary";
    const value: PhrasingContent = { type: "text", value: summary ? text : `${name}: ${text}` };
    const block: Paragraph = generatedBlock({
      type: "paragraph",
      children: [summary ? { type: "emphasis", children: [value] } : value],
    });
    if (summary) blocks.unshift(block);
    else blocks.push(block);
  }
  return blocks;
}

/** The fields of a whole file that a search can filter on, with their types. */
function filters(fields: Record<string, Field>) {
  const properties: NonNullable<DocumentMetadata["properties"]> = {};
  for (const [name, field] of Object.entries(fields)) {
    if (name === "Summary") continue;
    if (field.valueArray) {
      const items = field.valueArray.map(scalarOf).filter((v) => v !== undefined);
      if (items.length > 0) properties[name] = items.map(String);
      continue;
    }
    const value = scalarOf(field);
    if (value !== undefined) properties[name] = value;
  }
  return properties;
}

const isText = (block: RootContent | undefined, form: RegExp) =>
  (block?.type === "paragraph" || block?.type === "heading") &&
  block.children.every((c) => c.type === "text") &&
  form.test(block.children.map((c) => (c as { value: string }).value).join(""));

/**
 * The blocks without the frame the service writes around a recording: the heading with its times, the size of the
 * picture, the labels and the list of key frames. The anchors, the metadata and the assets have all of it.
 */
function withoutFrame(blocks: RootContent[]) {
  return blocks.filter((block, i) => {
    const next = blocks[i + 1];
    if (block.type === "heading") return !isText(block, /^(?:Video|Audio): [\d:.]+ => [\d:.]+$/);
    if (block.type === "list") return !isText(blocks[i - 1], /^Key Frames$/);
    return !(
      isText(block, /^Width: \d+\s+Height: \d+$/) ||
      (isText(block, /^Transcript$/) && next?.type === "code") ||
      (isText(block, /^Key Frames$/) && next?.type === "list")
    );
  });
}

/** The times of the key frames to keep; parts of a video can share one. */
function frameTimes(contents: MediaContent[], all: boolean): number[] {
  const found = new Set<number>();
  const cuts: number[] = [];
  for (const content of contents) {
    for (const at of content.KeyFrameTimesMs ?? content.keyFrameTimesMs ?? []) found.add(at);
    for (const [, at] of (content.markdown ?? "").matchAll(/\(keyFrame\.(\d+)\.jpg\)/g)) {
      found.add(Number(at));
    }
    cuts.push(content.startTimeMs, ...(content.cameraShotTimesMs ?? []));
  }
  const times = [...found].sort((a, b) => a - b);
  if (all) return times;
  let last: number | undefined;
  return times.filter((at) => {
    const from = last;
    const keep =
      from === undefined || at - from >= 10_000 || cuts.some((cut) => from < cut && cut <= at);
    if (keep) last = at;
    return keep;
  });
}

/** The part that covers all the others, whose fields are about the whole file. */
function wholeOf(contents: Analysis["contents"]) {
  const ranges = contents.map((c) =>
    c.kind === "document" ? [c.startPageNumber, c.endPageNumber] : [c.startTimeMs, c.endTimeMs],
  ) as [number, number][];
  const first = Math.min(...ranges.map(([start]) => start));
  const last = Math.max(...ranges.map(([, end]) => end));
  return contents.find((_, i) => ranges[i]![0] === first && ranges[i]![1] === last);
}

/** The bytes of a reply, or undefined once they pass `limit`. */
async function readUpTo(response: Response, limit: number): Promise<Uint8Array | undefined> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > limit) return;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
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
      // Silence gives a transcript without cues.
      if (captions.tree.children.length || /^WEBVTT\s*$/.test(block.value)) continue;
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

/** A key frame's image, or why there is none. */
type Frame = Uint8Array | "missing" | "over_limit";
const FRAMES_AT_ONCE = 8;

async function mapAnalysis(
  result: Analysis,
  input: ConverterInput,
  allFrames: boolean,
  loadFrame: (atMs: number, limit: number) => Promise<Frame>,
): Promise<ConverterResult> {
  const { maxPages } = input.limits;
  const tree: Root = { type: "root", children: [] };
  const book = new AnchorBook();
  const whole = wholeOf(result.contents);
  const languages = new Set<string | undefined>();
  let properties: DocumentMetadata["properties"] = {};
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
    const fields = content.fields ?? {};
    if (content === whole) properties = { ...properties, ...filters(fields) };
    const written = fieldBlocks(fields);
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
      for (const block of written) tree.children.push(anchorBlock(block, ...pages));
      if (!ranges.length) {
        for (const anchor of pages)
          ranges.push({ span: { offset: 0, length: markdown.length }, anchor });
      }
    } else {
      for (const block of written) tree.children.push(anchorBlock(block, time(content)));
      const media = await mapMedia(content, withoutFrame(blocks), input, time);
      for (const block of media) tree.children.push(block);
      const { width, height } = content;
      if (width && height) properties = { width, height, ...properties };
      for (const { locale } of content.transcriptPhrases ?? []) languages.add(locale);
      continue;
    }
    for (const block of blocks) {
      const ids = ranges.filter(({ span }) => intersects(block, span)).map((r) => r.anchor);
      tree.children.push(anchorBlock(block, ...ids));
    }
  }
  const assets: Asset[] = [];
  const warnings: Warning[] = [];
  const assetBytes = new Map<string, Uint8Array>();
  let left = input.limits.maxInflatedBytes;
  const frames = input.keepAssets
    ? frameTimes(
        result.contents.filter((c) => c.kind !== "document"),
        allFrames,
      )
    : [];
  for (let at = 0; at < frames.length; at += FRAMES_AT_ONCE) {
    const some = frames.slice(at, at + FRAMES_AT_ONCE);
    const limit = Math.min(input.limits.maxBytes, Math.max(0, left));
    const loaded = await Promise.all(
      some.map((atMs) => (limit > 0 ? loadFrame(atMs, limit) : "over_limit")),
    );
    for (const [i, atMs] of some.entries()) {
      const frame = loaded[i] as Frame;
      const anchor = book.add({ startS: atMs / 1000, endS: atMs / 1000 });
      const id = `keyFrame.${atMs}`;
      const asset: Asset = { id, name: `${id}.jpg`, mediaType: "image/jpeg", anchor };
      if (frame === "missing") {
        warnings.push({ code: "image_missing", message: `No image available for ${id}`, anchor });
        continue;
      }
      assets.push(asset);
      const sha256 = frame === "over_limit" ? "" : createHash("sha256").update(frame).digest("hex");
      const known = assetBytes.has(sha256);
      if (frame === "over_limit" || (!known && frame.byteLength > left)) {
        warnings.push(
          assetOverLimit(
            asset,
            `Key frame ${asset.name} exceeded the asset byte limit`,
            asset.anchor,
          ),
        );
        continue;
      }
      asset.byteLength = frame.byteLength;
      asset.sha256 = sha256;
      if (known) continue;
      assetBytes.set(sha256, frame);
      left -= frame.byteLength;
    }
  }
  const [language] = languages;
  return {
    tree,
    anchors: book.list(),
    metadata: {
      ...(pageCount ? { pageCount } : {}),
      ...(language && languages.size === 1 ? { language } : {}),
      ...(Object.keys(properties).length > 0 ? { properties } : {}),
    },
    assets,
    warnings,
    ...(input.keepAssets ? { assetBytes } : {}),
  };
}

export function azureContentUnderstandingConverter(
  options: AzureContentUnderstandingOptions,
): Converter {
  const settings = azureSettings(id, options);
  const { analyzerId, keyFrames = "scenes" } = options;
  if (
    analyzerId !== undefined &&
    (typeof analyzerId !== "string" || !/^[a-zA-Z0-9._-]{1,64}$/.test(analyzerId))
  ) {
    throw new ConvertError("invalid_input", "Invalid Azure analyzerId", {
      converter: id,
      option: "analyzerId",
    });
  }
  if (keyFrames !== "scenes" && keyFrames !== "all") {
    throw new ConvertError("invalid_input", 'keyFrames must be "scenes" or "all"', {
      converter: id,
      option: "keyFrames",
    });
  }
  return {
    id,
    revision: "3",
    accepts,
    leavesMachine: true,
    paid: true,
    deterministic: false,
    retention: settings.options.retention,
    options: { ...settings.options, analyzerId, keyFrames },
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
      return runAzure<Analysis>(settings, input, ({ endpoint, key, fetch, signal }) => {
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
            if (response.status !== 202)
              throw { status: response.status, error: await errorOf(response) };
            return {
              location: response.headers.get("operation-location"),
              retryAfter: response.headers.get("retry-after"),
            };
          },
          async poll(operationId) {
            const response = await fetch(`${base}/analyzerResults/${operationId}?${version}`, {
              headers,
            });
            if (!response.ok) throw { status: response.status, error: await errorOf(response) };
            const body = (await response.json()) as {
              status: string;
              result?: Analysis;
              error?: AzureError;
            };
            return {
              status: body.status.replace(/^./, (c) => c.toLowerCase()),
              result: body.result,
              error: body.error,
              retryAfter: response.headers.get("retry-after"),
            };
          },
          finish: (result, operationId) =>
            mapAnalysis(result, input, keyFrames === "all", async (atMs, limit) => {
              const url = `${base}/analyzerResults/${operationId}/files/keyFrames/${atMs}?${version}`;
              try {
                const response = await fetch(url, { headers });
                if (response.ok) return (await readUpTo(response, limit)) ?? "over_limit";
              } catch {
                signal.throwIfAborted();
              }
              return "missing";
            }),
        };
      });
    },
  };
}
