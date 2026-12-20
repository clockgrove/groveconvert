/** Axis-aligned box on a page: `[x0, y0, x1, y1]`. */
export type BoundingBox = [x0: number, y0: number, x1: number, y1: number];

/** Location in a paginated source. */
export interface PageAnchor {
  id: string;
  /** 1-based page number. */
  page: number;
  bbox?: BoundingBox;
}

/** Location in a named section of the source. */
export interface SectionAnchor {
  id: string;
  section: string;
}

/** Time range in seconds. */
export interface TimeAnchor {
  id: string;
  startS: number;
  endS: number;
}

/** Cell range in a spreadsheet. */
export interface SheetAnchor {
  id: string;
  sheet: string;
  /** A1 notation. */
  range: string;
}

/** Location on a presentation slide. */
export interface SlideAnchor {
  id: string;
  /** 1-based slide number. */
  slide: number;
}

/** Location by fragment identifier. */
export interface FragmentAnchor {
  id: string;
  fragment: string;
}

/** Any anchor kind. */
export type Anchor =
  | PageAnchor
  | SectionAnchor
  | TimeAnchor
  | SheetAnchor
  | SlideAnchor
  | FragmentAnchor;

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
}

/** Markdown range tied to anchors. */
export interface Segment {
  /** UTF-16 code-unit offset into `markdown`, inclusive. */
  start: number;
  /** UTF-16 code-unit offset into `markdown`, exclusive. */
  end: number;
  /** Ids of the anchors this range maps to. */
  anchors: string[];
}

/** Binary resource extracted from the source. */
export interface Asset {
  id: string;
  name: string;
  mediaType: string;
  byteLength?: number;
  /** 64 lowercase hex characters. */
  sha256?: string;
}

/** Non-fatal conversion issue. */
export interface Warning {
  code: string;
  message: string;
  /** Id of the related anchor. */
  anchor?: string;
}

/** Tool that produced the document. */
export interface Producer {
  name: string;
  version: string;
  converter: string;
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
}
