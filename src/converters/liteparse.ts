import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import { ConvertError } from "../errors.ts";
import type { LiteParseConfig, LiteParseModule, PageComplexity } from "../liteparse-types.ts";
import { loadNativePeer, native as nativePeer, peerProblem } from "../peers.ts";
import { svgExternalReference } from "../svg.ts";
import { bundledTessdata } from "../tessdata.ts";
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

/** A converter backed by LiteParse; `load` supplies the module, `problem` why it cannot be used, `tessdata` the folder with the bundled English data. */
export function liteparseConverterWith(
  id: string,
  load: () => Promise<LiteParseModule | undefined>,
  options: { problem?: () => string | undefined; tessdata?: () => Promise<string> } = {},
): Converter {
  const { problem, tessdata = bundledTessdata } = options;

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
        const stats = await complexity(
          mod,
          {
            ...configFor(input, ocrLanguage(id, input), input.ocr?.tessdataPath),
            ocrEnabled: false,
          },
          input,
        );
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
        const stats = await complexity(mod, config, input);
        const parser = new mod.LiteParse(config);
        const needsOcr = new Set(stats.filter((s) => s.needsOcr).map((s) => s.pageNumber));
        result = mapLiteParse(await parser.parse(input.bytes), {
          needsOcr,
          keepAssets: input.keepAssets === true,
        });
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
  problem: () => peerProblem(nativePeer),
});
