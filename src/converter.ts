import type { Root } from "mdast";
import type {
  Anchor,
  Asset,
  CanonicalDocument,
  DocumentMetadata,
  Retention,
  Warning,
} from "./document.ts";
import type { Limits } from "./limits.ts";
import type { PageRanges } from "./pages.ts";

/** Caller-supplied hints about the input. */
export interface Hints {
  mediaType?: string;
  encoding?: string;
  language?: string;
  /** Address a web page came from; its relative links and images are then written in full. */
  url?: string;
}

/** What a converter receives. */
export interface ConverterInput {
  bytes: Uint8Array;
  name?: string;
  /** Detected media type of `bytes`. */
  mediaType: string;
  hints: Hints;
  limits: Limits;
  /** Attachment nesting depth; 0 for the top-level file. */
  depth: number;
  /** OCR the caller allows; absent means no OCR data is loaded or fetched. */
  ocr?: OcrOptions;
  /** Pages, slides or sheets the caller asked for, as inclusive 1-based ranges. A converter may skip the others; the pipeline drops what it returns of them. */
  pages?: PageRanges;
  /** Aborts when the caller cancels the call or its time limit passes; only set for a converter that runs in the calling thread. */
  signal?: AbortSignal;
  /** When true, return the bytes of each listed asset in `ConverterResult.assetBytes`. */
  keepAssets?: boolean;
  /** Converts an embedded file through the same pipeline, one level deeper. */
  convertChild?: (child: {
    bytes: Uint8Array;
    name?: string;
    hints?: Hints;
  }) => Promise<CanonicalDocument>;
}

/** What a converter returns; `serialize` turns the tree into markdown and segments. */
export interface ConverterResult {
  /** Blocks carry their anchor ids in `data.anchors`. */
  tree: Root;
  metadata?: Omit<DocumentMetadata, "mediaType">;
  anchors: Anchor[];
  /** May reference anchors by id. */
  warnings: Warning[];
  assets: Asset[];
  /** Documents embedded in the source. */
  children?: CanonicalDocument[];
  /** Bytes of listed assets keyed by their `sha256`; only read when `keepAssets` was set. */
  assetBytes?: Map<string, Uint8Array>;
}

/** Cheap forecast of a conversion. */
export interface Estimate {
  mediaType: string;
  bytes: number;
  pages: number;
  /** Whether `pages` is counted rather than guessed. */
  pagesExact: boolean;
  /** Pages with no usable text layer, when the converter can tell. */
  pagesNeedingOcr?: number;
  /** Length of a recording in seconds, when the converter can tell. */
  durationS?: number;
  /** Whether `durationS` is known rather than guessed; present with it. */
  durationExact?: boolean;
  /** Requests a hosted service would receive; absent for local converters. */
  calls?: number;
  /** What the conversion would cost; absent for local converters. */
  price?: PriceQuote | "unknown";
}

export interface PriceQuote {
  /** US dollars for the whole conversion. */
  usd: number;
  /** Vendor page the rate was read from. */
  source: string;
  /** Date the page was read, YYYY-MM-DD. */
  read: string;
}

export interface OcrOptions {
  /** Folder holding a Tesseract `<language>.traineddata` file for each language; without it the bundled English data is used. */
  tessdataPath?: string;
  /** Tesseract language codes joined by `+`; default `eng`. */
  language?: string;
}

export interface Converter {
  /** Stable name, recorded as the producer's converter. */
  readonly id: string;
  /** Changes whenever the output for the same input may change. */
  readonly revision: string;
  /** Media types this converter handles. */
  readonly accepts: readonly string[];
  /** True when content leaves this machine (hosted services). */
  readonly leavesMachine: boolean;
  /** For a converter that leaves the machine, the retention terms its requests run under; recorded in producer.retention, as `"provider-terms"` when omitted. */
  readonly retention?: Retention;
  /** True when using it costs money; like one that leaves the machine, it runs only when the caller names it. */
  readonly paid: boolean;
  /** True when the same input and revision always give the same output. */
  readonly deterministic: boolean;
  /** For a converter that leaves the machine: true when it sends only the pages in `ConverterInput.pages`. Without it, a call that selects pages is refused, since the whole file would be sent. */
  readonly selectsPages?: boolean;
  /** Settings that shape the output (model, route, prompt mode); hashed into the cache key of a non-deterministic converter. Never holds a credential. */
  readonly options?: Readonly<Record<string, unknown>>;
  /** Whether the converter can run here (tool on PATH, key present). */
  available(): Promise<boolean>;
  /** Why `available()` is false, when the converter can say: a missing peer and its install command, or the error that stopped it loading. */
  unavailableReason?(): Promise<string | undefined>;
  /** Forecasts size and pages without converting. */
  estimate(input: ConverterInput): Promise<Estimate>;
  /** Converts the input; throws `ConvertError` on failure. */
  convert(input: ConverterInput): Promise<ConverterResult>;
}
