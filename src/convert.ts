import { readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import type { Converter, ConverterInput, Hints } from "./converter.ts";
import type { CanonicalDocument } from "./document.ts";
import { ConvertError, type ErrorRecord, fromErrorRecord, refuse } from "./errors.ts";
import { type Limits, resolveLimits } from "./limits.ts";
import { detectMediaType } from "./detect.ts";
import type { Registry } from "./registry.ts";
import { toCanonical } from "./serialize.ts";
import { scanZip } from "./zip.ts";

export type ConvertInput =
  | Uint8Array
  | ArrayBuffer
  | ReadableStream<Uint8Array>
  | AsyncIterable<Uint8Array>;

export interface ConvertOptions {
  /** File name; its extension helps tell text formats apart. */
  name?: string;
  hints?: Hints;
  /** Overrides of `defaultLimits`. */
  limits?: Partial<Limits>;
  /** Id of the converter to use; required for one that leaves the machine. */
  converter?: string;
  /** Extra converters registered after the built-ins; conversion then runs in the calling thread. */
  converters?: Converter[];
}

const zipTypes = new Set([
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
function version(): string {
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

/** Reads the whole input, refusing as soon as it passes `maxBytes`. Always returns a fresh buffer. */
export async function readInput(input: ConvertInput, limits: Limits): Promise<Uint8Array> {
  if (input instanceof Uint8Array || input instanceof ArrayBuffer) {
    const view = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (view.byteLength > limits.maxBytes) throw tooBig(limits);
    return new Uint8Array(view);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const take = (chunk: Uint8Array): void => {
    total += chunk.byteLength;
    if (total > limits.maxBytes) throw tooBig(limits);
    chunks.push(chunk);
  };
  if (typeof (input as ReadableStream<Uint8Array>).getReader === "function") {
    const reader = (input as ReadableStream<Uint8Array>).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        take(value);
      }
    } catch (e) {
      await reader.cancel().catch(() => {});
      throw e;
    } finally {
      reader.releaseLock();
    }
  } else {
    const iterator = (input as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
    let finished = false;
    try {
      for (;;) {
        const r = await iterator.next();
        if (r.done) {
          finished = true;
          break;
        }
        take(r.value);
      }
    } catch (e) {
      if (!finished) await iterator.return?.().catch(() => {});
      throw e;
    }
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

export interface PipelineOptions {
  name?: string;
  hints?: Hints;
  limits: Limits;
  converter?: string;
  registry: Registry;
  depth: number;
}

/** Detects, pre-scans containers, selects a converter and builds the canonical document. */
export async function runPipeline(
  bytes: Uint8Array,
  options: PipelineOptions,
): Promise<CanonicalDocument> {
  const { name, limits, registry, depth } = options;
  const hints = options.hints ?? {};
  const mediaType = await detectMediaType(bytes, name, hints);
  if (zipTypes.has(mediaType)) scanZip(bytes, limits);
  const converter = await registry.select(mediaType, options.converter);
  const input: ConverterInput = {
    bytes,
    mediaType,
    hints,
    limits,
    depth,
    convertChild: async (child) => {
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
        limits,
        registry,
        depth: depth + 1,
      });
    },
  };
  if (name !== undefined) input.name = name;
  try {
    const result = await converter.convert(input);
    return toCanonical(result, mediaType, {
      name: "@clockgrove/groveconvert",
      version: version(),
      converter: `${converter.id}@${converter.revision}`,
    });
  } catch (e) {
    if (e instanceof ConvertError) throw e;
    throw new ConvertError(
      "convert_failed",
      e instanceof Error ? e.message : String(e),
      { converter: converter.id, mediaType },
      { cause: e },
    );
  }
}

function timeoutError(limits: Limits): ConvertError {
  return refuse("timeoutMs", `Conversion took longer than ${limits.timeoutMs} ms`);
}

/** Races `work` against the time limit; the work is abandoned on expiry. */
export async function withTimeout<T>(work: Promise<T>, limits: Limits): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeoutError(limits)), limits.timeoutMs);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

type WorkerReply = { ok: true; document: CanonicalDocument } | { ok: false; error: ErrorRecord };

export interface WorkerData extends Omit<PipelineOptions, "registry" | "hints"> {
  hints?: Hints;
  bytes: Uint8Array;
}

function runInWorker(bytes: Uint8Array, options: ConvertOptions, limits: Limits) {
  const workerUrl = new URL(
    import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js",
    import.meta.url,
  );
  const workerData: WorkerData = {
    bytes,
    name: options.name,
    hints: options.hints,
    limits,
    converter: options.converter,
    depth: 0,
  };
  return new Promise<CanonicalDocument>((resolve, reject) => {
    const worker = new Worker(workerUrl, {
      workerData,
      resourceLimits: {
        maxOldGenerationSizeMb: limits.maxMemoryMb,
        maxYoungGenerationSizeMb: Math.max(16, Math.min(128, Math.floor(limits.maxMemoryMb / 8))),
        stackSizeMb: 4,
      },
      transferList: [bytes.buffer as ArrayBuffer],
    });
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(timeoutError(limits))), limits.timeoutMs);
    worker.once("message", (reply: WorkerReply) =>
      finish(() => (reply.ok ? resolve(reply.document) : reject(fromErrorRecord(reply.error)))),
    );
    worker.once("error", (e: Error & { code?: string }) =>
      finish(() =>
        reject(
          e.code === "ERR_WORKER_OUT_OF_MEMORY"
            ? refuse("maxMemoryMb", `Conversion used more than ${limits.maxMemoryMb} MiB`)
            : new ConvertError("convert_failed", e.message, {}, { cause: e }),
        ),
      ),
    );
    worker.once("exit", (code) =>
      finish(() =>
        reject(new ConvertError("convert_failed", `Worker exited with code ${code}`, {})),
      ),
    );
  });
}

/** Converts a file to a canonical document. */
export async function convert(
  input: ConvertInput,
  options: ConvertOptions = {},
): Promise<CanonicalDocument> {
  const limits = resolveLimits(options.limits);
  const bytes = await readInput(input, limits);
  if (options.converters) {
    const { defaultRegistry } = await import("./converters/index.ts");
    const registry = defaultRegistry();
    for (const c of options.converters) registry.register(c);
    return withTimeout(
      runPipeline(bytes, {
        name: options.name,
        hints: options.hints,
        limits,
        converter: options.converter,
        registry,
        depth: 0,
      }),
      limits,
    );
  }
  return runInWorker(bytes, options, limits);
}
