/** Structural types for the parts of LiteParse that GroveConvert reads; Bounding boxes are top-left-origin, 72-DPI page coordinates. */

export interface LiteParseConfig {
  ocrEnabled?: boolean | undefined;
  ocrBackend?: "tesseract" | undefined;
  ocrLanguage?: string | undefined;
  tessdataPath?: string | undefined;
  maxPages?: number | undefined;
  extractBlocks?: boolean | undefined;
  keepHeadersFooters?: boolean | undefined;
  /** 1-based page numbers separated by commas. */
  targetPages?: string | undefined;
  pageOrientationCorrections?: { page: number; angle: 90 | 180 | 270 }[] | undefined;
  extractScreenshots?: boolean | undefined;
  extractImages?: boolean | undefined;
  imageMode?: "off" | undefined;
  outputFormat?: "json" | undefined;
  quiet?: boolean | undefined;
  continueOnPageError?: boolean | undefined;
  ocrFailureFatal?: boolean | undefined;
  extractAnnotations?: boolean | undefined;
  emitWordBoxes?: boolean | undefined;
  dpi?: number | undefined;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutCell {
  text: string;
  bbox?: Rect | undefined;
  colspan?: number | undefined;
  rowspan?: number | undefined;
}

export interface LayoutBlock {
  kind: string;
  text?: string | undefined;
  level?: number | undefined;
  bold?: boolean | undefined;
  italic?: boolean | undefined;
  ordered?: boolean | undefined;
  marker?: string | undefined;
  lines?: string[] | undefined;
  lang?: string | undefined;
  header?: LayoutCell[] | undefined;
  rows?: LayoutCell[][] | undefined;
  headerRows?: number | undefined;
  id?: string | undefined;
  format?: string | undefined;
  bbox?: Rect | undefined;
  /** Indexes into the page's `textItems`. */
  textItemIndices?: number[] | undefined;
}

export interface LiteParsePage {
  pageNum: number;
  width: number;
  height: number;
  text: string;
  markdown: string;
  blocks?: LayoutBlock[] | undefined;
  /** `confidence`, 0 to 1, is set on text read by OCR. */
  textItems?:
    | {
        text: string;
        confidence?: number | undefined;
        x?: number | undefined;
        y?: number | undefined;
        width?: number | undefined;
        height?: number | undefined;
        words?: ({ text: string } & Rect)[] | undefined;
      }[]
    | undefined;
  annotations?:
    | {
        subtype: string;
        uri?: string | undefined;
        rect?: Rect | undefined;
        quadpointRects?: Rect[];
      }[]
    | undefined;
}

export interface LiteParseImage {
  id: string;
  name: string;
  page: number;
  bbox: Rect;
  width: number;
  height: number;
  format: string;
  duplicateOf?: string | undefined;
  bytes: ArrayLike<number>;
}

export interface LiteParseScreenshot {
  pageNum: number;
  width: number;
  height: number;
  imageBuffer?: Uint8Array | undefined;
}

export interface LiteParseResult {
  totalPages: number;
  pages: LiteParsePage[];
  images: LiteParseImage[];
  screenshots: LiteParseScreenshot[];
  pageErrors: { pageNum: number; message: string }[];
  creator?: string | undefined;
  producer?: string | undefined;
}

export interface PageComplexity {
  pageNumber: number;
  needsOcr: boolean;
  /** In square points. */
  pageArea?: number | undefined;
}

export interface LiteParseParser {
  parse(data: Uint8Array): Promise<LiteParseResult>;
  isComplex(data: Uint8Array): Promise<PageComplexity[]>;
}

export interface LiteParseModule {
  LiteParse: new (config: LiteParseConfig) => LiteParseParser;
}
