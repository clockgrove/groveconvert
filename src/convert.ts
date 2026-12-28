import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import type {
  Converter,
  ConverterInput,
  ConverterResult,
  Estimate,
  Hints,
  OcrOptions,
} from "./converter.ts";
import { type ConversionCache, cacheKey, memoryCache, optionsHash } from "./cache.ts";
import { assetOverLimit } from "./asset-limits.ts";
import type { CanonicalDocument } from "./document.ts";
import { ConvertError, refuse } from "./errors.ts";
import { type Limits, resolveLimits } from "./limits.ts";
import { calendarConverter } from "./converters/calendar.ts";
import { captionsConverter } from "./converters/captions.ts";
import { csvConverter } from "./converters/csv.ts";
import { htmlConverter } from "./converters/html.ts";
import { markdownConverter } from "./converters/markdown.ts";
import { textConverter } from "./converters/text.ts";
import { detectForConverter } from "./detect.ts";
import { countSelected, formatPages, type PageRanges, parsePages, selectPages } from "./pages.ts";
import type { Registry } from "./registry.ts";
import { toCanonical } from "./serialize.ts";
import { takeDataUrls } from "./data-urls.ts";
import { runInWorker } from "./worker-pool.ts";
import { scanZip } from "./zip.ts";

export type ConvertInput =
  Uint8Array | ArrayBuffer | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>;

export interface ConvertOptions {
  /** File name; its extension helps tell text formats apart. */
  name?: string;
  hints?: Hints;
  /** OCR data the caller allows converters to load; without it no OCR data is loaded or downloaded. */
  ocr?: OcrOptions;
  /** Pages, slides or sheets to convert, counted from 1, such as `"1-3,7,12-"`; default: all. */
  pages?: string;
  /** Cancels the call, which then rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Overrides of `defaultLimits`. */
  limits?: Partial<Limits>;
  /** Id of the converter to use; required for one that leaves the machine. */
  converter?: string;
  /** Extra converters registered after the built-ins; one of these, when selected, runs in the calling thread. */
  converters?: Converter[];
  /** Where results of non-deterministic converters are kept; default: one in-memory cache per process. */
  cache?: ConversionCache;
  /** Run the converter again even when the cache holds a result, and replace it. */
  force?: boolean;
}

export interface ConvertAssetsOptions extends ConvertOptions {
  /** Also return the bytes of every listed asset. */
  assets: true;
}

export interface DocumentWithAssets {
  document: CanonicalDocument;
  /** Bytes of each listed asset, keyed by its sha256. */
  assets: Map<string, Uint8Array>;
}

const zipTypes = new Set([
  "application/zip",
  "application/epub+zip",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-word.document.macroEnabled.12",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel.sheet.macroEnabled.12",
  "application/vnd.ms-excel.sheet.binary.macroEnabled.12",
]);

let packageVersion: string | undefined;
export function version(): string {
  packageVersion ??= (
    JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version: string;
    }
  ).version;
  return packageVersion;
}

function tooBig(limits: Limits): ConvertError {
  return refuse("maxBytes", `Input is larger than the limit of ${limits.maxBytes} bytes`);
}

/** Refuses options of the wrong type, which would otherwise fail far from their cause. */
function checkOptions(options: ConvertOptions): void {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object");
  }
  const { name, converters, signal } = options;
  const wrong =
    name !== undefined && typeof name !== "string"
      ? "name must be a string"
      : converters !== undefined && !Array.isArray(converters)
        ? "converters must be an array"
        : signal !== undefined && !(signal instanceof AbortSignal)
          ? "signal must be an AbortSignal"
          : undefined;
  if (wrong) throw new TypeError(wrong);
}

/** `work`, or a rejection with the signal's reason as soon as it is aborted. The work itself goes on. */
function orAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    void work.then(resolve, reject).then(() => signal.removeEventListener("abort", cancel));
  });
}

/** Reads the chunks of a stream one at a time; `end` tells its producer to stop. */
function chunkReader(input: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>): {
  next: () => Promise<{ done?: boolean; value?: Uint8Array | undefined }>;
  end: () => Promise<unknown>;
  release: () => void;
} {
  if (typeof (input as ReadableStream<Uint8Array>).getReader === "function") {
    const reader = (input as ReadableStream<Uint8Array>).getReader();
    return {
      next: () => reader.read(),
      end: () => reader.cancel(),
      release: () => reader.releaseLock(),
    };
  }
  const iterator = (input as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
  return {
    next: async () => iterator.next(),
    end: async () => {
      // A generator that waits for data takes `return` only after that, so a Node stream is ended itself.
      if (input instanceof Readable) input.destroy();
      return iterator.return?.();
    },
    release: () => {},
  };
}

/**
 * Reads the whole input, refusing as soon as it passes `maxBytes` and stopping as soon as `signal` is
 * aborted, also while a chunk is awaited. Always returns a fresh buffer.
 */
export async function readInput(
  input: ConvertInput,
  limits: Limits,
  signal: AbortSignal = new AbortController().signal,
): Promise<Uint8Array> {
  signal.throwIfAborted();
  const kind = input as Partial<ReadableStream & AsyncIterable<Uint8Array>> | null | undefined;
  if (
    !(input instanceof Uint8Array || input instanceof ArrayBuffer) &&
    typeof kind?.getReader !== "function" &&
    typeof kind?.[Symbol.asyncIterator] !== "function"
  ) {
    const got = input === null ? "null" : Array.isArray(input) ? "an array" : typeof input;
    throw new TypeError(
      `input must be a Uint8Array, an ArrayBuffer or a stream of bytes, not ${got}${got === "string" ? "; read the file first, or encode the text" : ""}`,
    );
  }
  if (input instanceof Uint8Array || input instanceof ArrayBuffer) {
    const view = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (view.byteLength > limits.maxBytes) throw tooBig(limits);
    return new Uint8Array(view);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = chunkReader(input);
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await orAborted(reader.next(), signal);
      if (done) {
        finished = true;
        break;
      }
      signal.throwIfAborted();
      if (!(value instanceof Uint8Array)) {
        throw new TypeError(
          `input must be a stream of Uint8Array chunks, not ${value === null ? "null" : typeof value}${typeof value === "string" ? "; leave out the stream's encoding" : ""}`,
        );
      }
      total += value.byteLength;
      if (total > limits.maxBytes) throw tooBig(limits);
      // A copy, since a producer may fill the same buffer again for its next chunk.
      chunks.push(new Uint8Array(value));
    }
  } finally {
    // Not awaited: a producer that hangs would hold up the error.
    if (!finished) void reader.end().catch(() => {});
    reader.release();
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

export interface AssetStore {
  bytes: Map<string, Uint8Array>;
  total: number;
}

export interface PipelineOptions {
  name?: string;
  hints?: Hints;
  ocr?: OcrOptions;
  limits: Limits;
  converter?: string;
  pages?: PageRanges;
  signal?: AbortSignal;
  registry: Registry;
  depth: number;
  assets?: AssetStore;
}

function inputType(
  bytes: Uint8Array,
  options: Pick<PipelineOptions, "converter" | "name" | "hints">,
  registry: Registry,
) {
  const named = options.converter === undefined ? undefined : registry.get(options.converter);
  return detectForConverter(bytes, options.name, options.hints, named?.accepts);
}

/** Detects the type, pre-scans a zip container and selects the converter. */
async function prepare(
  bytes: Uint8Array,
  options: PipelineOptions,
): Promise<{ converter: Converter; input: ConverterInput }> {
  const { name, limits } = options;
  const hints = options.hints ?? {};
  const mediaType = await inputType(bytes, options, options.registry);
  if (zipTypes.has(mediaType)) scanZip(bytes, limits);
  const converter = await options.registry.select(mediaType, options.converter);
  const input: ConverterInput = { bytes, mediaType, hints, limits, depth: options.depth };
  if (name !== undefined) input.name = name;
  if (options.ocr !== undefined) input.ocr = options.ocr;
  if (options.signal !== undefined) input.signal = options.signal;
  if (options.pages !== undefined) {
    if (converter.leavesMachine && !converter.selectsPages) {
      throw new ConvertError(
        "invalid_input",
        `${converter.id} sends the whole file, so it cannot take pages`,
        { option: "pages", converter: converter.id },
      );
    }
    input.pages = options.pages;
  }
  return { converter, input };
}

function failed(e: unknown, converter: Converter, mediaType: string): ConvertError {
  if (e instanceof ConvertError) return e;
  return new ConvertError(
    "convert_failed",
    e instanceof Error ? e.message : String(e),
    { converter: converter.id, mediaType },
    { cause: e },
  );
}

/** Detects, pre-scans containers and forecasts the conversion without converting. */
export async function runEstimate(bytes: Uint8Array, options: PipelineOptions): Promise<Estimate> {
  const { converter, input } = await prepare(bytes, options);
  try {
    return await converter.estimate(input);
  } catch (e) {
    throw failed(e, converter, input.mediaType);
  }
}

/** Moves the verified bytes of the listed assets into `store`, warning about those over a limit. */
function keepAssetBytes(result: ConverterResult, store: AssetStore, limits: Limits): void {
  for (const asset of result.assets) {
    if (!asset.sha256 || store.bytes.has(asset.sha256)) continue;
    const b = result.assetBytes?.get(asset.sha256);
    if (b === undefined) continue;
    if (createHash("sha256").update(b).digest("hex") !== asset.sha256) continue;
    const which =
      b.byteLength > limits.maxBytes
        ? "maxBytes"
        : store.total + b.byteLength > limits.maxInflatedBytes
          ? "maxInflatedBytes"
          : undefined;
    if (which) {
      result.warnings.push(
        assetOverLimit(
          asset,
          `Asset "${asset.name}" (${b.byteLength} bytes) was left out: it would pass the ${which} limit of ${limits[which]} bytes.`,
        ),
      );
      continue;
    }
    store.bytes.set(asset.sha256, new Uint8Array(b));
    store.total += b.byteLength;
    // Large files hold hundreds of megabytes of pictures, so each is let go once it is copied.
    result.assetBytes?.delete(asset.sha256);
  }
}

/** Detects, pre-scans containers, selects a converter and builds the canonical document. */
export async function runPipeline(
  bytes: Uint8Array,
  options: PipelineOptions,
): Promise<CanonicalDocument> {
  const { limits, registry, depth } = options;
  const { converter, input } = await prepare(bytes, options);
  const { mediaType } = input;
  const store = options.assets;
  if (store) input.keepAssets = true;
  input.convertChild = async (child) => {
    if (depth + 1 > limits.maxAttachmentDepth) {
      throw refuse(
        "maxAttachmentDepth",
        `Attachments are nested deeper than the limit of ${limits.maxAttachmentDepth}`,
      );
    }
    if (child.bytes.byteLength > limits.maxBytes) throw tooBig(limits);
    return runPipeline(child.bytes, {
      name: child.name,
      hints: child.hints,
      ocr: options.ocr,
      limits,
      registry,
      depth: depth + 1,
      assets: store,
      signal: options.signal,
    });
  };
  try {
    const forecast = await converter.estimate(input);
    const pages = input.pages ? countSelected(input.pages, forecast.pages) : forecast.pages;
    if (forecast.pagesExact && pages > limits.maxPages) {
      throw refuse(
        "maxPages",
        `The input has ${pages} pages to convert, more than the limit of ${limits.maxPages}`,
      );
    }
    // The estimate is a step of the converter's own, which may have outlived the call.
    options.signal?.throwIfAborted();
    const result = await converter.convert(input);
    if (input.pages) selectPages(result, input.pages, forecast);
    takeDataUrls(result, store !== undefined);
    if (store) keepAssetBytes(result, store, limits);
    delete result.assetBytes;
    const language = input.hints.language;
    if (language && !result.metadata?.language) {
      result.metadata = { ...result.metadata, language };
    }
    return toCanonical(result, mediaType, {
      name: "@clockgrove/groveconvert",
      version: version(),
      converter: `${converter.id}@${converter.revision}`,
      leavesMachine: converter.leavesMachine,
      // A hosted converter that declares no terms made no zero-retention request.
      ...(converter.leavesMachine ? { retention: converter.retention ?? "provider-terms" } : {}),
    });
  } catch (e) {
    throw failed(e, converter, mediaType);
  }
}

function timeoutError(limits: Limits): ConvertError {
  return refuse("timeoutMs", `Conversion took longer than ${limits.timeoutMs} ms`);
}

/**
 * Runs a whole call, reading its input included, within one time limit. The signal that `run` gets is
 * aborted when the time is up or the caller's signal is, with the reason that the call then rejects with.
 */
async function withinTime<T>(
  limits: Limits,
  signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(timeoutError(limits)), limits.timeoutMs);
  const cancel = () => stop.abort(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  try {
    // Whatever `run` waits for, a cache of the caller's included, the call ends in time.
    return await orAborted(run(stop.signal), stop.signal);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

type Task = "convert" | "convertAssets" | "estimate";

/** What a worker gets for one call. */
export interface WorkerCall extends Omit<PipelineOptions, "registry" | "hints" | "signal"> {
  task: Task;
  hints?: Hints;
  bytes: Uint8Array;
}

/** Largest file after which a worker is used again. */
const SMALL = 1024 * 1024;

/**
 * Types read by parsers in plain JavaScript that keep nothing of a file: no native code, no WebAssembly memory
 * and no files inside. Only after one of these does a worker take another call.
 */
const plainTypes = new Set(
  [
    markdownConverter,
    htmlConverter,
    csvConverter,
    textConverter,
    captionsConverter,
    calendarConverter,
  ].flatMap((c) => c.accepts),
);

/** Whether the worker may take another call after this result: only a small, plain text. */
function leavesNothing(result: unknown, size: number): boolean {
  if (size > SMALL) return false;
  const r = result as Partial<CanonicalDocument & Estimate & DocumentWithAssets>;
  const mediaType = r.mediaType ?? r.metadata?.mediaType ?? r.document?.metadata.mediaType;
  return mediaType !== undefined && plainTypes.has(mediaType);
}

function convertInWorker<T>(
  task: Task,
  bytes: Uint8Array,
  options: ConvertOptions,
  limits: Limits,
  signal: AbortSignal,
): Promise<T> {
  const call: WorkerCall = {
    task,
    bytes,
    name: options.name,
    hints: options.hints,
    ocr: options.ocr,
    limits,
    converter: options.converter,
    pages: options.pages === undefined ? undefined : parsePages(options.pages),
    depth: 0,
  };
  const size = bytes.byteLength;
  return runInWorker<T>(call, {
    transfer: [bytes.buffer as ArrayBuffer],
    maxMemoryMb: limits.maxMemoryMb,
    signal,
    reuseAfter: (result) => leavesNothing(result, size),
  });
}

const defaultCache = memoryCache();

/**
 * Runs `task` in a worker thread with resource limits. Only when the selected converter is one
 * of the caller's own objects, which cannot cross a thread boundary, does it run in this thread.
 */
export async function dispatch<T>(
  task: Task,
  input: ConvertInput,
  given: ConvertOptions,
): Promise<T> {
  checkOptions(given);
  // The call reads its options after it has waited, and the caller may change them by then.
  const options = { ...given };
  if (given.hints) options.hints = { ...given.hints };
  if (given.ocr) options.ocr = { ...given.ocr };
  if (given.converters) options.converters = [...given.converters];
  const limits = resolveLimits(options.limits);
  return withinTime(limits, options.signal, (signal) =>
    runCall<T>(task, input, options, limits, signal),
  );
}

async function runCall<T>(
  task: Task,
  input: ConvertInput,
  options: ConvertOptions,
  limits: Limits,
  signal: AbortSignal,
): Promise<T> {
  const pages = options.pages === undefined ? undefined : parsePages(options.pages);
  const bytes = await readInput(input, limits, signal);
  const own = options.converters ?? [];
  if (own.length === 0) return convertInWorker<T>(task, bytes, options, limits, signal);
  const { defaultRegistry } = await import("./converters/index.ts");
  const registry = defaultRegistry();
  for (const c of own) registry.register(c);
  const mediaType = await inputType(bytes, options, registry);
  const chosen = await registry.select(mediaType, options.converter);
  if (!own.includes(chosen)) {
    return convertInWorker<T>(task, bytes, options, limits, signal);
  }
  const pipeline = {
    name: options.name,
    hints: options.hints,
    ocr: options.ocr,
    limits,
    converter: options.converter,
    pages,
    signal,
    registry,
    depth: 0,
  };
  const run = async (): Promise<T> => {
    signal.throwIfAborted();
    if (task === "convertAssets") {
      const assets: AssetStore = { bytes: new Map(), total: 0 };
      const work = runPipeline(bytes, { ...pipeline, assets }).then((document) => ({
        document,
        assets: assets.bytes,
      }));
      return orAborted(work as Promise<T>, signal);
    }
    const work = task === "estimate" ? runEstimate(bytes, pipeline) : runPipeline(bytes, pipeline);
    return orAborted(work as Promise<T>, signal);
  };
  if (chosen.deterministic || task === "estimate") return run();
  const cache = options.cache ?? defaultCache;
  const key = cacheKey({
    source: createHash("sha256").update(bytes).digest("hex"),
    converter: chosen.id,
    revision: chosen.revision,
    options: optionsHash({
      converter: chosen.options ?? {},
      hints: options.hints ?? {},
      ocr: options.ocr ?? null,
      // How long a call may take and how much heap it may use do not change its result.
      limits: { ...limits, timeoutMs: undefined, maxMemoryMb: undefined },
      assets: task === "convertAssets",
      ...(pages ? { pages: formatPages(pages) } : {}),
    }),
  });
  if (options.force !== true) {
    const hit = await cache.get(key);
    if (hit !== undefined) {
      return (
        task === "convertAssets"
          ? { document: hit.document, assets: hit.assets ?? new Map() }
          : hit.document
      ) as T;
    }
  }
  const result = await run();
  const made = (
    task === "convertAssets" ? (result as DocumentWithAssets).document : result
  ) as CanonicalDocument;
  // A page the service failed on may be read next time.
  if (made.warnings.some((w) => w.code === "page_failed" || w.code === "part_failed"))
    return result;
  if (task === "convertAssets") {
    const { document, assets } = result as DocumentWithAssets;
    await cache.set(key, { document, assets });
  } else {
    await cache.set(key, { document: result as CanonicalDocument });
  }
  return result;
}

/** Converts a file to a canonical document. */
export function convert(
  input: ConvertInput,
  options: ConvertAssetsOptions,
): Promise<DocumentWithAssets>;
export function convert(input: ConvertInput, options?: ConvertOptions): Promise<CanonicalDocument>;
export function convert(
  input: ConvertInput,
  options: ConvertOptions | ConvertAssetsOptions = {},
): Promise<CanonicalDocument | DocumentWithAssets> {
  const withAssets = (options as { assets?: unknown } | null)?.assets === true;
  return dispatch(withAssets ? "convertAssets" : "convert", input, options);
}
