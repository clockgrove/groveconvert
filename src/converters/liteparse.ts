import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import { ConvertError } from "../errors.ts";
import type {
  LiteParseConfig,
  LiteParseModule,
  LiteParsePage,
  LiteParseResult,
  PageComplexity,
} from "../liteparse-types.ts";
import { type HeifDecoderModule, heifToPng, loadHeifDecoder } from "../heif-decode.ts";
import { heifPictures } from "../heif.ts";
import { heifPeer, loadNativePeer, native as nativePeer, peerProblem } from "../peers.ts";
import { imageMetadata } from "../image-metadata.ts";
import { fittingDpi, imagePageArea, refuseHugeImage, refuseHugeSize } from "../image-size.ts";
import { inPages, targetPages } from "../pages.ts";
import { svgExternalReference } from "../svg.ts";
import { bundledTessdata } from "../tessdata.ts";
import { tiffDirectories, tiffStartingAt } from "../tiff.ts";
import { MIN_OCR_CONFIDENCE, mapLiteParse, ocrQuality } from "./liteparse-map.ts";
import { pdfPageCount } from "./pdf-count.ts";
import { activeNames, pdfInfo } from "./pdf.ts";

const accepts = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/tiff",
  "image/webp",
  "image/heic",
  "image/heif",
  "image/bmp",
  "image/gif",
  "image/svg+xml",
] as const;

const isHeif = (mediaType: string) => mediaType === "image/heic" || mediaType === "image/heif";

/** Names the pictures of a file with several that were not converted. */
function skippedPictures(bytes: Uint8Array): string | undefined {
  const pictures = heifPictures(bytes) ?? [];
  if (pictures.length < 2) return undefined;
  const main = Math.max(
    0,
    pictures.findIndex((p) => p.primary),
  );
  const others = pictures
    .map((p, i) => ({ n: i + 1, p }))
    .filter(({ n }) => n !== main + 1)
    .map(({ n, p }) => `picture ${n} (${p.width} x ${p.height})`);
  const list =
    others.length < 2 ? (others[0] ?? "") : `${others.slice(0, -1).join(", ")} or ${others.at(-1)}`;
  const shown = pictures[main];
  return `the file holds ${pictures.length} pictures; picture ${main + 1} (${shown?.width} x ${shown?.height}), the main one, was converted, not ${list}`;
}

const language = /^[A-Za-z0-9_]+$/;

const encrypted = (message: string) =>
  new ConvertError("input_refused", message, { reason: "encrypted" });

/** Validates the OCR option and returns its language; throws before parsing when a language needs data the caller did not give. */
function ocrLanguage(id: string, input: ConverterInput): string {
  const ocr = input.ocr;
  const lang = ocr?.language ?? "eng";
  const tessdataPath = ocr?.tessdataPath;
  for (const part of lang.split("+")) {
    if (!language.test(part)) {
      throw new ConvertError("unavailable", `OCR language "${part}" is not a valid language code`, {
        converter: id,
      });
    }
    if (tessdataPath === undefined) {
      if (part !== "eng") {
        throw new ConvertError(
          "unavailable",
          `OCR language "${part}" needs ocr.tessdataPath, a folder holding ${part}.traineddata`,
          { converter: id },
        );
      }
      continue;
    }
    const file = join(tessdataPath, `${part}.traineddata`);
    if (!existsSync(file)) {
      throw new ConvertError("unavailable", `OCR data file ${file} does not exist`, {
        converter: id,
      });
    }
  }
  return lang;
}

function configFor(
  input: ConverterInput,
  language: string,
  tessdataPath: string | undefined,
): LiteParseConfig {
  return {
    ocrEnabled: true,
    ocrBackend: "tesseract",
    ocrLanguage: language,
    tessdataPath,
    extractBlocks: true,
    // Lines that differ only in their digits count as repeated, so an invoice number would go.
    keepHeadersFooters: true,
    // Links in block text come only as underlines; their addresses are annotations, matched by words.
    extractAnnotations: true,
    emitWordBoxes: true,
    extractScreenshots: input.keepAssets === true,
    extractImages: true,
    imageMode: "off",
    outputFormat: "json",
    quiet: true,
    maxPages: input.limits.maxPages,
    continueOnPageError: true,
    ocrFailureFatal: false,
  };
}

/** Resolution pages are drawn at, and of the page pictures. */
const DEFAULT_DPI = 150;

/** Resolution when some pages need OCR: small print and tables read worse at 150. */
const OCR_DPI = 250;

/** Pages read again at other angles in one file; each costs three more OCR passes. */
const MAX_TURNED_PAGES = 8;

/**
 * Reads the file and then draws its page pictures. In one pass every page would be drawn at the
 * resolution OCR needs, while the memory OCR takes is still held.
 */
async function parseAndDraw(
  mod: LiteParseModule,
  config: LiteParseConfig,
  bytes: Uint8Array,
): Promise<LiteParseResult> {
  const result = await parseUpright(mod, { ...config, extractScreenshots: false }, bytes);
  if (!config.extractScreenshots) return result;
  const drawn = await new mod.LiteParse({
    ...config,
    ocrEnabled: false,
    extractBlocks: false,
    extractAnnotations: false,
    emitWordBoxes: false,
    extractImages: false,
    dpi: Math.min(config.dpi ?? DEFAULT_DPI, DEFAULT_DPI),
  }).parse(bytes);
  const failed = new Set(result.pageErrors.map((e) => e.pageNum));
  return {
    ...result,
    screenshots: drawn.screenshots,
    pageErrors: [...result.pageErrors, ...drawn.pageErrors.filter((e) => !failed.has(e.pageNum))],
  };
}

/**
 * Parses the file, then reads each page whose OCR is mostly wrong or sideways again, turned by 90,
 * 180 and 270 degrees, and keeps the angle that reads best. Scans fed in sideways and photos that rely
 * on an EXIF orientation come out upright.
 */
async function parseUpright(
  mod: LiteParseModule,
  config: LiteParseConfig,
  bytes: Uint8Array,
): Promise<LiteParseResult> {
  const result = await new mod.LiteParse(config).parse(bytes);
  const poor = result.pages
    .filter((p) => {
      const quality = ocrQuality(p);
      return quality && (quality.sideways || quality.confidence < MIN_OCR_CONFIDENCE);
    })
    .slice(0, MAX_TURNED_PAGES)
    .map((p) => p.pageNum);
  if (poor.length === 0) return result;
  const best = new Map<number, { score: number; page: LiteParsePage }>();
  for (const angle of [90, 180, 270] as const) {
    const turned = await new mod.LiteParse({
      ...config,
      extractImages: false,
      targetPages: poor.join(","),
      pageOrientationCorrections: poor.map((page) => ({ page, angle })),
    }).parse(bytes);
    for (const page of turned.pages) {
      const quality = ocrQuality(page);
      if (!quality || quality.sideways || quality.confidence < MIN_OCR_CONFIDENCE) continue;
      const score = quality.confidence * quality.chars;
      if (score > (best.get(page.pageNum)?.score ?? 0)) best.set(page.pageNum, { score, page });
    }
  }
  return { ...result, pages: result.pages.map((p) => best.get(p.pageNum)?.page ?? p) };
}

/** Parses each page of a TIFF on its own; LiteParse reads only the first of a file. */
async function parseTiff(
  mod: LiteParseModule,
  config: LiteParseConfig,
  input: ConverterInput,
): Promise<LiteParseResult> {
  const all: LiteParseResult = {
    totalPages: 0,
    pages: [],
    images: [],
    screenshots: [],
    pageErrors: [],
  };
  for (const offset of tiffDirectories(input.bytes, Number.POSITIVE_INFINITY) ?? []) {
    const n = ++all.totalPages;
    if (input.pages && !inPages(input.pages, n)) continue;
    const one = await parseAndDraw(
      mod,
      { ...config, targetPages: undefined },
      tiffStartingAt(input.bytes, offset),
    );
    all.pages.push(...one.pages.map((p) => ({ ...p, pageNum: n })));
    all.images.push(...one.images.map((i) => ({ ...i, page: n, id: `${n}-${i.id}` })));
    all.screenshots.push(...one.screenshots.map((s) => ({ ...s, pageNum: n })));
    all.pageErrors.push(...one.pageErrors.map((e) => ({ ...e, pageNum: n })));
  }
  return all;
}

/** A converter backed by LiteParse; `load` supplies the module, `problem` why it cannot be used, `tessdata` the folder with the bundled English data. */
export function liteparseConverterWith(
  id: string,
  load: () => Promise<LiteParseModule | undefined>,
  options: {
    problem?: () => string | undefined;
    tessdata?: () => Promise<string>;
    heif?: {
      load: () => Promise<HeifDecoderModule | undefined>;
      problem: () => string | undefined;
    };
  } = {},
): Converter {
  const { problem, tessdata = bundledTessdata } = options;
  const heif = options.heif ?? { load: loadHeifDecoder, problem: () => peerProblem(heifPeer) };

  async function module(): Promise<LiteParseModule> {
    const mod = await load();
    if (!mod) {
      const reason = problem?.();
      throw new ConvertError(
        "unavailable",
        `LiteParse could not be loaded${reason === undefined ? "" : `: ${reason}`}`,
        { converter: id },
      );
    }
    return mod;
  }

  /** The main picture of a HEIC or HEIF file as a PNG, which LiteParse can read. */
  async function decodeHeif(input: ConverterInput): Promise<Uint8Array> {
    const decoder = await heif.load();
    if (!decoder) {
      const reason =
        heif.problem() ?? `${heifPeer.name}@${heifPeer.version} is needed: ${heifPeer.install}`;
      throw new ConvertError(
        "unavailable",
        `reading ${input.mediaType} needs ${heifPeer.name}: ${reason}`,
        { converter: id, mediaType: input.mediaType, reasons: [reason] },
      );
    }
    try {
      return await heifToPng(decoder, input.bytes, (width, height) =>
        refuseHugeSize(width, height, input.limits),
      );
    } catch (cause) {
      throw fail(cause, "decoded");
    }
  }

  function guard(input: ConverterInput): void {
    refuseHugeImage(input.bytes, input.mediaType, input.limits);
    if (input.mediaType === "image/svg+xml") {
      const reference = svgExternalReference(input.bytes);
      if (reference !== undefined) {
        throw new ConvertError(
          "input_refused",
          `the SVG has an external reference (${reference}), which is not followed`,
          { reason: "external_reference", converter: id },
        );
      }
    }
  }

  function fail(cause: unknown, what: string): ConvertError {
    if (cause instanceof ConvertError) return cause;
    if (/encrypt|password/i.test(String(cause))) return encrypted("the PDF is encrypted");
    return new ConvertError(
      "convert_failed",
      `the file could not be ${what}`,
      { converter: id },
      {
        cause,
      },
    );
  }

  /** What `estimate` found, for the `convert` of the same call: on a long file it takes as long as reading it. */
  type Scan = { pages: number; stats: PageComplexity[] };
  const scanned = new WeakMap<ConverterInput, Scan>();

  /** Bound the scan of an unselected file even when it will be refused. */
  async function complexity(
    mod: LiteParseModule,
    config: LiteParseConfig,
    input: ConverterInput,
  ): Promise<Scan> {
    const image = { pageNumber: 1, needsOcr: true };
    if (isHeif(input.mediaType)) return { pages: 1, stats: [image] };
    const limit = input.pages ? Number.POSITIVE_INFINITY : input.limits.maxPages + 1;
    if (input.mediaType === "image/tiff") {
      const pages = tiffDirectories(input.bytes, limit - 1);
      if (pages && pages.length > 1) {
        return {
          pages: pages.length,
          stats: pages.map((_, i) => ({ pageNumber: i + 1, needsOcr: true })),
        };
      }
    }
    const total = input.mediaType === "application/pdf" ? await pdfPageCount(mod, input.bytes) : 1;
    const probe = new mod.LiteParse({
      ...config,
      maxPages: Math.min(total, limit),
    });
    const stats = await probe.isComplex(input.bytes);
    if (stats.length === 0 && input.mediaType !== "application/pdf") stats.push(image);
    return { pages: total, stats };
  }

  return {
    id,
    revision: "8",
    accepts,
    leavesMachine: false,
    paid: false,
    deterministic: true,
    available: async () => (await load()) !== undefined,
    async unavailableReason() {
      return (await load()) === undefined ? problem?.() : undefined;
    },
    async estimate(input): Promise<Estimate> {
      const mod = await module();
      guard(input);
      try {
        const scan = await complexity(
          mod,
          {
            ...configFor(input, ocrLanguage(id, input), input.ocr?.tessdataPath),
            ocrEnabled: false,
          },
          input,
        );
        scanned.set(input, scan);
        return {
          mediaType: input.mediaType,
          bytes: input.bytes.byteLength,
          pages: scan.pages,
          pagesExact: true,
          pagesNeedingOcr: scan.stats.filter((s) => s.needsOcr).length,
        };
      } catch (cause) {
        throw fail(cause, "read");
      }
    },
    async convert(input): Promise<ConverterResult> {
      const mod = await module();
      guard(input);
      const png = isHeif(input.mediaType) ? await decodeHeif(input) : undefined;
      const language = ocrLanguage(id, input);
      const config = configFor(
        input,
        language,
        input.ocr?.tessdataPath ?? (await tessdata().catch(() => undefined)),
      );
      // Without the English data OCR is off: pages with no text layer keep the warning `needs_ocr`.
      if (config.tessdataPath === undefined) config.ocrEnabled = false;
      let result: ConverterResult;
      try {
        const scan = scanned.get(input);
        const ranges = input.pages;
        let stats: PageComplexity[];
        if (ranges) {
          const all = scan ?? (await complexity(mod, config, input));
          config.targetPages = targetPages(ranges, all.pages);
          stats = all.stats.filter((s) => inPages(ranges, s.pageNumber));
        } else if (scan) {
          stats = scan.stats;
        } else if (input.mediaType === "application/pdf") {
          // A direct whole-file conversion needs only OCR hints. The parse returns the count.
          stats = await new mod.LiteParse(config).isComplex(input.bytes);
        } else {
          stats = (await complexity(mod, config, input)).stats;
        }
        const wanted = config.ocrEnabled && stats.some((s) => s.needsOcr) ? OCR_DPI : DEFAULT_DPI;
        const area = stats.reduce(
          (most, s) => Math.max(most, s.pageArea ?? 0),
          png ? imagePageArea(png, "image/png") : imagePageArea(input.bytes, input.mediaType),
        );
        config.dpi = fittingDpi(wanted, area, input.limits);
        const parsed =
          input.mediaType === "image/tiff" && (tiffDirectories(input.bytes, 2)?.length ?? 0) > 1
            ? await parseTiff(mod, config, input)
            : await parseAndDraw(mod, config, png ?? input.bytes);
        const needsOcr = new Set(stats.filter((s) => s.needsOcr).map((s) => s.pageNumber));
        result = mapLiteParse(parsed, {
          needsOcr,
          ocrRan: config.ocrEnabled === true,
          keepAssets: input.keepAssets === true,
        });
      } catch (cause) {
        throw fail(cause, "converted");
      }
      const own =
        input.mediaType === "application/pdf"
          ? await pdfInfo(input.bytes)
          : await imageMetadata(input.bytes, input.mediaType);
      const properties = { ...own.properties, ...result.metadata?.properties };
      result.metadata = {
        ...own,
        ...result.metadata,
        ...(Object.keys(properties).length > 0 ? { properties } : {}),
      };
      if (input.mediaType === "application/pdf") {
        const active = activeNames(input.bytes);
        if (active.length > 0) {
          result.warnings.push({
            code: "active_content_ignored",
            message: `the PDF carries active content (${active.map((n) => `/${n}`).join(", ")}) which was ignored`,
          });
        }
      }
      const skipped = isHeif(input.mediaType) ? skippedPictures(input.bytes) : undefined;
      if (skipped !== undefined)
        result.warnings.push({ code: "pictures_skipped", message: skipped });
      return result;
    },
  };
}

export const liteparseConverter: Converter = liteparseConverterWith("liteparse", loadNativePeer, {
  problem: () => peerProblem(nativePeer),
});
