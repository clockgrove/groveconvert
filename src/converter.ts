import type { Root } from "mdast";
import type { Anchor, Asset, CanonicalDocument, DocumentMetadata, Warning } from "./document.ts";
import type { Limits } from "./limits.ts";

/** Caller-supplied hints about the input. */
export interface Hints {
  mediaType?: string;
  encoding?: string;
  language?: string;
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
  /** True when using it costs money. */
  readonly paid: boolean;
  /** True when the same input and revision always give the same output. */
  readonly deterministic: boolean;
  /** Whether the converter can run here (tool on PATH, key present). */
  available(): Promise<boolean>;
  /** Forecasts size and pages without converting. */
  estimate(input: ConverterInput): Promise<Estimate>;
  /** Converts the input; throws `ConvertError` on failure. */
  convert(input: ConverterInput): Promise<ConverterResult>;
}
