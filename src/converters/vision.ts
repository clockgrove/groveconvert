import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import type { Root, RootContent } from "mdast";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { Warning } from "../document.ts";
import { ConvertError } from "../errors.ts";
import {
  checkKeyEnv,
  countPages,
  type HostedOptions,
  hostedFailure,
  quote,
  readKey,
} from "../hosted.ts";
import type { LiteParseModule } from "../liteparse-types.ts";
import {
  aiPeer,
  loadNativePeer,
  loadPeer,
  native,
  openaiCompatiblePeer,
  peerProblem,
} from "../peers.ts";
import { hasEncrypt } from "./pdf.ts";

export type VisionRoute = "vercel-ai-gateway" | "openrouter";

const baseUrls: Record<VisionRoute, string> = {
  "vercel-ai-gateway": "https://ai-gateway.vercel.sh/v1",
  openrouter: "https://openrouter.ai/api/v1",
};

const common =
  "Transcribe this page to GitHub-flavoured markdown. Keep headings, lists and tables (GFM tables), " +
  "and write mathematics as $...$ or $$...$$. Answer with the markdown only: no commentary and no code " +
  "fences around the answer. Describe each figure in one short italic line.";

// Changing either prompt changes the output: bump `revision` below.
export const visionPrompt: string = `${common} The image is one page of a document.`;
export const visionPdfPrompt: string =
  `${common} The file is a whole PDF. Begin each page with a line "<!-- page N -->", ` +
  "where N is the page number counted from 1.";

export interface VisionOptions extends HostedOptions {
  route: VisionRoute;
  /** The model id, as the route names it (e.g. "openai/gpt-5-mini"); the caller's choice. */
  model: string;
  /** Send the whole PDF in one call, for a model that reads PDFs; default false (render each page). */
  pdf?: boolean;
  /** Converter id; default "vision". */
  id?: string;
  /** DPI pages are rendered at; default 150. */
  dpi?: number;
  /** Loads the LiteParse native peer; default loadNativePeer. For tests. */
  liteparse?: () => Promise<LiteParseModule | undefined>;
}

const accepts = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif"] as const;

const loadAi = () => loadPeer(aiPeer, () => import("ai"));
const loadProvider = () =>
  loadPeer(openaiCompatiblePeer, () => import("@ai-sdk/openai-compatible"));

function stripFence(text: string): string {
  const m = /^\s*```(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(text);
  return (m ? (m[1] ?? "") : text).trim();
}

const marker = /^[ \t]*<!--\s*page\s+(\d+)\s*-->[ \t]*$/gim;

/** Splits a whole-PDF reply at its page markers; null when it has none. */
function splitPages(text: string): Map<number, string> | null {
  const found = [...text.matchAll(marker)];
  if (found.length === 0) return null;
  const pages = new Map<number, string>();
  found.forEach((m, i) => {
    const n = Number(m[1]);
    const start = (m.index ?? 0) + m[0].length;
    const end = found[i + 1]?.index ?? text.length;
    const body = text.slice(start, end).trim();
    const preamble = i === 0 ? text.slice(0, m.index ?? 0).trim() : "";
    const chunk = preamble === "" ? body : `${preamble}\n\n${body}`;
    pages.set(n, pages.has(n) ? `${pages.get(n)}\n\n${chunk}` : chunk);
  });
  return pages;
}

export function visionConverter(options: VisionOptions): Converter {
  const id = options.id ?? "vision";
  const { route, model } = options;
  if (!Object.hasOwn(baseUrls, route)) {
    throw new ConvertError(
      "unavailable",
      `${id} route must be "vercel-ai-gateway" or "openrouter"`,
      {
        converter: id,
      },
    );
  }
  if (typeof model !== "string" || model.trim() === "") {
    throw new ConvertError("unavailable", `${id} needs the id of the model to use`, {
      converter: id,
    });
  }
  const keyEnv = checkKeyEnv(id, options.keyEnv);
  const pdfMode = options.pdf === true;
  const dpi = options.dpi ?? 150;
  const loadLiteParse = options.liteparse ?? loadNativePeer;

  async function generate(
    key: string,
    input: ConverterInput,
    prompt: string,
    part:
      | { type: "image"; image: Uint8Array; mediaType: string }
      | { type: "file"; data: Uint8Array; mediaType: string },
  ): Promise<string> {
    try {
      const [ai, provider] = await Promise.all([loadAi(), loadProvider()]);
      if (!ai || !provider)
        throw new ConvertError("unavailable", unavailable() ?? "peer missing", { converter: id });
      const openai = provider.createOpenAICompatible({
        name: route,
        baseURL: baseUrls[route],
        apiKey: key,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
      const { text } = await ai.generateText({
        model: openai.chatModel(model),
        messages: [{ role: "user", content: [{ type: "text", text: prompt }, part] }],
        maxRetries: 0,
        temperature: 0,
        abortSignal: AbortSignal.timeout(input.limits.timeoutMs),
      });
      return stripFence(text);
    } catch (e) {
      throw hostedFailure(id, key, e);
    }
  }

  function unavailable(): string | undefined {
    return peerProblem(aiPeer) ?? peerProblem(openaiCompatiblePeer);
  }

  async function renderPages(input: ConverterInput): Promise<Uint8Array[]> {
    if (hasEncrypt(input.bytes)) {
      throw new ConvertError("input_refused", "the PDF is encrypted", { reason: "encrypted" });
    }
    const mod = await loadLiteParse();
    if (!mod) {
      const reason = peerProblem(native);
      throw new ConvertError(
        "unavailable",
        `the LiteParse peer could not be loaded${reason === undefined ? "" : `: ${reason}`}`,
        { converter: id },
      );
    }
    try {
      const parser = new mod.LiteParse({
        ocrEnabled: false,
        extractScreenshots: true,
        imageMode: "off",
        outputFormat: "json",
        quiet: true,
        maxPages: input.limits.maxPages,
        continueOnPageError: true,
        dpi,
      });
      const result = await parser.parse(input.bytes);
      return [...(result.screenshots ?? [])]
        .sort((a, b) => a.pageNum - b.pageNum)
        .flatMap((s) => {
          const bytes = s.imageBuffer ?? (s.imageBytes ? Uint8Array.from(s.imageBytes) : undefined);
          return bytes ? [bytes] : [];
        });
    } catch (cause) {
      if (cause instanceof ConvertError) throw cause;
      throw new ConvertError("convert_failed", "the PDF pages could not be rendered", {
        converter: id,
      });
    }
  }

  return {
    id,
    // Bump when visionPrompt or visionPdfPrompt changes.
    revision: "1",
    accepts,
    leavesMachine: true,
    paid: true,
    deterministic: false,
    options: { route, model, pdf: pdfMode },
    async available() {
      const [ai, provider] = await Promise.all([loadAi(), loadProvider()]);
      return ai !== undefined && provider !== undefined;
    },
    async unavailableReason() {
      await Promise.all([loadAi(), loadProvider()]);
      return unavailable();
    },
    async estimate(input): Promise<Estimate> {
      const { pages, pagesExact } = await countPages(input);
      const whole = input.mediaType !== "application/pdf" || pdfMode;
      return {
        mediaType: input.mediaType,
        bytes: input.bytes.byteLength,
        pages,
        pagesExact,
        calls: whole ? 1 : pages,
        price: quote(`vision:${route}`, model, pages),
      };
    },
    async convert(input): Promise<ConverterResult> {
      const key = readKey(id, keyEnv);
      const warnings: Warning[] = [];
      const book = new AnchorBook();
      const pages = new Map<number, string>();
      const isPdf = input.mediaType === "application/pdf";
      if (!isPdf) {
        pages.set(
          1,
          await generate(key, input, visionPrompt, {
            type: "image",
            image: input.bytes,
            mediaType: input.mediaType,
          }),
        );
      } else if (pdfMode) {
        if (hasEncrypt(input.bytes)) {
          throw new ConvertError("input_refused", "the PDF is encrypted", { reason: "encrypted" });
        }
        const text = await generate(key, input, visionPdfPrompt, {
          type: "file",
          data: input.bytes,
          mediaType: "application/pdf",
        });
        const split = splitPages(text);
        if (split) {
          for (const [n, md] of split) pages.set(n, md);
        } else {
          pages.set(1, text);
          warnings.push({
            code: "pages_unmarked",
            message: "the model's reply had no page markers; all of it is placed on page 1",
            anchor: book.add({ page: 1 }),
          });
        }
      } else {
        const shots = await renderPages(input);
        if (shots.length === 0) {
          throw new ConvertError("convert_failed", "no page could be rendered to an image", {
            converter: id,
          });
        }
        for (const [i, image] of shots.entries()) {
          pages.set(
            i + 1,
            await generate(key, input, visionPrompt, {
              type: "image",
              image,
              mediaType: "image/png",
            }),
          );
        }
      }
      const tree: Root = { type: "root", children: [] };
      const numbers = [...pages.keys()].sort((a, b) => a - b);
      for (const n of numbers) {
        const anchor = book.add({ page: n });
        const blocks: RootContent[] = fromMarkdown(pages.get(n) ?? "", {
          extensions: [gfm(), math()],
          mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
        }).children;
        for (const block of blocks) tree.children.push(anchorBlock(block, anchor));
      }
      return {
        tree,
        metadata: { pageCount: numbers.length === 0 ? 1 : Math.max(...numbers) },
        anchors: book.list(),
        warnings,
        assets: [],
      };
    },
  };
}
