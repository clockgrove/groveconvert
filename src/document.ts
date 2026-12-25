/** Axis-aligned box on a page: `[x0, y0, x1, y1]`. */
export type BoundingBox = [x0: number, y0: number, x1: number, y1: number];

/** Every key that names an anchor's kind or its location. */
type AnchorKey =
  "page" | "bbox" | "section" | "startS" | "endS" | "sheet" | "range" | "slide" | "fragment";

/** `T` with every other kind's keys marked absent, so an anchor is exactly one kind. */
type Exclusive<T> = T & { [K in Exclude<AnchorKey, keyof T>]?: never };

/** Location in a paginated source. */
export type PageAnchor = Exclusive<{
  id: string;
  /** 1-based page number. */
  page: number;
  bbox?: BoundingBox;
}>;

/** Location in a named section of the source. */
export type SectionAnchor = Exclusive<{
  id: string;
  section: string;
}>;

/** Time range in seconds. */
export type TimeAnchor = Exclusive<{
  id: string;
  startS: number;
  endS: number;
}>;

/** Cell range in a spreadsheet. */
export type SheetAnchor = Exclusive<{
  id: string;
  sheet: string;
  /** A1 notation. */
  range: string;
}>;

/** Location on a presentation slide. */
export type SlideAnchor = Exclusive<{
  id: string;
  /** 1-based slide number. */
  slide: number;
}>;

/** Location by fragment identifier. */
export type FragmentAnchor = Exclusive<{
  id: string;
  fragment: string;
}>;

/** Any anchor kind. */
export type Anchor =
  PageAnchor | SectionAnchor | TimeAnchor | SheetAnchor | SlideAnchor | FragmentAnchor;

/** Metadata describing the source document. */
export interface DocumentMetadata {
  mediaType: string;
  title?: string;
  authors?: string[];
  /** BCP 47 language tag. */
  language?: string;
  /** RFC 3339 date-time. */
  created?: string;
  /** RFC 3339 date-time. */
  modified?: string;
  /** Integer >= 1. */
  pageCount?: number;
  /** Source-specific metadata such as frontmatter keys or email headers. */
  properties?: Record<string, string | number | boolean | string[]>;
}

/** Markdown range tied to anchors. */
export interface Segment {
  /** UTF-16 code-unit offset into `markdown`, inclusive. */
  start: number;
  /** UTF-16 code-unit offset into `markdown`, exclusive. */
  end: number;
  /** Ids of the anchors this range maps to. */
  anchors: string[];
  /** `generated` when a model wrote this text about the source, as a summary or a description; absent otherwise. */
  source?: "generated";
}

/** Binary resource extracted from the source. */
export interface Asset {
  id: string;
  name: string;
  mediaType: string;
  byteLength?: number;
  /** 64 lowercase hex characters. */
  sha256?: string;
  /** Id of the anchor where the asset sits in the source, such as a page or a region of one. */
  anchor?: string;
}

/** Non-fatal conversion issue. */
export interface Warning {
  code: string;
  message: string;
  /** Id of the related anchor. */
  anchor?: string;
  /** Id of the asset the problem concerns, in the same document's `assets`. */
  asset?: string;
}

/**
 * The data-retention terms a hosted request ran under: "zero" means zero data retention was asked
 * on every request; "provider-terms" means the provider's own retention terms applied.
 */
export type Retention = "zero" | "provider-terms";

/** Tool that produced the document. */
export interface Producer {
  name: string;
  version: string;
  converter: string;
  /** True when the converter sent the content off this machine. */
  leavesMachine: boolean;
  /** The retention terms that applied when the content left the machine; absent for local converters. */
  retention?: Retention;
}

/** Converted document: Markdown plus the structure needed to locate its content in the source. */
export interface CanonicalDocument {
  /** CommonMark with GFM extensions. */
  markdown: string;
  metadata: DocumentMetadata;
  anchors: Anchor[];
  segments: Segment[];
  assets: Asset[];
  warnings: Warning[];
  producer: Producer;
  /** Id of the asset in the parent's `assets` this document was converted from; absent on the document `convert` returns for the file itself. */
  asset?: string;
  /** Documents embedded in the source, such as email attachments. */
  children?: CanonicalDocument[];
}
