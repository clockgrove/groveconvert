/** Structural types for the parts of LiteParse that GroveConvert reads; valid for the native and wasm peers. Bounding boxes are top-left-origin, 72-DPI page coordinates. */

export interface LiteParseConfig {
  ocrEnabled?: boolean | undefined;
  ocrBackend?: "tesseract" | undefined;
  ocrLanguage?: string | undefined;
  tessdataPath?: string | undefined;
  maxPages?: number | undefined;
  extractBlocks?: boolean | undefined;
  extractScreenshots?: boolean | undefined;
  extractImages?: boolean | undefined;
  imageMode?: "off" | undefined;
  outputFormat?: "json" | undefined;
  quiet?: boolean | undefined;
  continueOnPageError?: boolean | undefined;
  ocrFailureFatal?: boolean | undefined;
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
}

export interface LiteParsePage {
  pageNum: number;
  width: number;
  height: number;
  text: string;
  markdown: string;
  blocks?: LayoutBlock[] | undefined;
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

/** The native peer fills `imageBuffer`, the wasm peer `imageBytes`. */
export interface LiteParseScreenshot {
  pageNum: number;
  width: number;
  height: number;
  imageBuffer?: Uint8Array | undefined;
  imageBytes?: ArrayLike<number> | undefined;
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
}

export interface LiteParseParser {
  parse(data: Uint8Array): Promise<LiteParseResult>;
  isComplex(data: Uint8Array): Promise<PageComplexity[]>;
}

export interface LiteParseModule {
  LiteParse: new (config: LiteParseConfig) => LiteParseParser;
}
