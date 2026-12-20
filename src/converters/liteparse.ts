import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import { ConvertError } from "../errors.ts";
import type { LiteParseConfig, LiteParseModule, PageComplexity } from "../liteparse-types.ts";
import { loadNativePeer, loadWasmPeer, native as nativePeer, peerProblem, wasm } from "../peers.ts";
import { svgExternalReference } from "../svg.ts";
import { mapLiteParse } from "./liteparse-map.ts";
import { activeNames, hasEncrypt } from "./pdf.ts";

const accepts = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/tiff",
  "image/webp",
  "image/bmp",
  "image/gif",
  "image/svg+xml",
] as const;

const language = /^[A-Za-z0-9_]+$/;

const encrypted = (message: string) =>
  new ConvertError("input_refused", message, { reason: "encrypted" });

/** Whether Tesseract data may be used, and where from; throws before parsing when a file is missing. */
function ocrSettings(
  id: string,
  input: ConverterInput,
): { ocrEnabled: boolean; tessdataPath?: string; language: string } {
  const ocr = input.ocr;
  const lang = ocr?.language ?? "eng";
  const tessdataPath = ocr?.tessdataPath;
  const download = ocr?.allowDownloads?.includes("tessdata") === true;
  if (tessdataPath === undefined && !download) return { ocrEnabled: false, language: lang };
  for (const part of lang.split("+")) {
    if (!language.test(part)) {
      throw new ConvertError("unavailable", `OCR language "${part}" is not a valid language code`, {
        converter: id,
      });
    }
    const file = tessdataPath === undefined ? undefined : join(tessdataPath, `${part}.traineddata`);
    if (file !== undefined && !existsSync(file)) {
      throw new ConvertError("unavailable", `OCR data file ${file} does not exist`, {
        converter: id,
      });
    }
  }
  return tessdataPath === undefined
    ? { ocrEnabled: true, language: lang }
    : { ocrEnabled: true, tessdataPath, language: lang };
}

function configFor(id: string, native: boolean, input: ConverterInput): LiteParseConfig {
  if (!native) {
    return {
      ocrEnabled: false,
      extractBlocks: true,
      quiet: true,
      maxPages: input.limits.maxPages,
      continueOnPageError: true,
    };
  }
  const ocr = ocrSettings(id, input);
  return {
    ocrEnabled: ocr.ocrEnabled,
    ocrBackend: "tesseract",
    ocrLanguage: ocr.language,
    tessdataPath: ocr.tessdataPath,
    extractBlocks: true,
    extractScreenshots: true,
    extractImages: true,
    imageMode: "off",
    outputFormat: "json",
    quiet: true,
    maxPages: input.limits.maxPages,
    continueOnPageError: true,
    ocrFailureFatal: false,
  };
}

/** A converter backed by a LiteParse peer; `load` supplies the module, `native` whether it can OCR and extract images, `problem` why the peer cannot be used. */
export function liteparseConverterWith(
  id: string,
  load: () => Promise<LiteParseModule | undefined>,
  options: { native: boolean; problem?: () => string | undefined },
): Converter {
  const { native, problem } = options;

  async function module(): Promise<LiteParseModule> {
    const mod = await load();
    if (!mod) {
      const reason = problem?.();
      throw new ConvertError(
        "unavailable",
        `the LiteParse peer could not be loaded${reason === undefined ? "" : `: ${reason}`}`,
        { converter: id },
      );
    }
    return mod;
  }

  function guard(input: ConverterInput): void {
    if (input.mediaType === "application/pdf" && hasEncrypt(input.bytes)) {
      throw encrypted("the PDF is encrypted");
    }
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

  /** Counts one page past the limit, so the caller can refuse a file with more pages than allowed. */
  async function complexity(
    mod: LiteParseModule,
    config: LiteParseConfig,
    input: ConverterInput,
  ): Promise<PageComplexity[]> {
    const probe = new mod.LiteParse({ ...config, maxPages: input.limits.maxPages + 1 });
    const stats = await probe.isComplex(input.bytes);
    if (stats.length === 0 && input.mediaType !== "application/pdf") {
      return [{ pageNumber: 1, needsOcr: true }];
    }
    return stats;
  }

  return {
    id,
    revision: "1",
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
        const stats = await complexity(mod, configFor(id, native, input), input);
        return {
          mediaType: input.mediaType,
          bytes: input.bytes.byteLength,
          pages: Math.max(stats.length, input.mediaType === "application/pdf" ? 0 : 1),
          pagesExact: true,
          pagesNeedingOcr: stats.filter((s) => s.needsOcr).length,
        };
      } catch (cause) {
        throw fail(cause, "read");
      }
    },
    async convert(input): Promise<ConverterResult> {
      const mod = await module();
      guard(input);
      const config = configFor(id, native, input);
      let result: ConverterResult;
      try {
        const stats = await complexity(mod, config, input);
        const parser = new mod.LiteParse(config);
        const needsOcr = new Set(stats.filter((s) => s.needsOcr).map((s) => s.pageNumber));
        result = mapLiteParse(await parser.parse(input.bytes), { needsOcr });
      } catch (cause) {
        throw fail(cause, "converted");
      }
      if (input.mediaType === "application/pdf") {
        const active = activeNames(input.bytes);
        if (active.length > 0) {
          result.warnings.push({
            code: "active_content_ignored",
            message: `the PDF carries active content (${active.map((n) => `/${n}`).join(", ")}) which was ignored`,
          });
        }
      }
      return result;
    },
  };
}

export const liteparseConverter: Converter = liteparseConverterWith("liteparse", loadNativePeer, {
  native: true,
  problem: () => peerProblem(nativePeer),
});

export const liteparseWasmConverter: Converter = liteparseConverterWith(
  "liteparse-wasm",
  loadWasmPeer,
  { native: false, problem: () => peerProblem(wasm) },
);
