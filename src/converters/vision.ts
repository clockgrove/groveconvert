import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "../math-syntax.ts";
import type { Root, RootContent } from "mdast";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { Warning } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { costOf, gatewayOf, stripFence, sumOfCosts, type VisionRoute } from "../gateway.ts";
import { inPages, targetPages } from "../pages.ts";
import {
  checkKeyEnv,
  type HostedOptions,
  deadlineOf,
  hostedFailure,
  hostedFetch,
  quote,
  readKey,
} from "../hosted.ts";
import type { LiteParseModule } from "../liteparse-types.ts";
import { loadNativePeer, loadPeer, native, peerProblem } from "../peers.ts";
import { pdfPageCount } from "./pdf-count.ts";
import { hasEncrypt } from "./pdf.ts";
import { aiPeer, openaiCompatiblePeer } from "../services/vision.ts";

export type { VisionRoute } from "../gateway.ts";

const common =
  "Transcribe this page to GitHub-flavoured markdown. Keep headings, lists and tables (GFM tables), " +
  "and write mathematics as $...$ or $$...$$. Answer with the markdown only: no commentary and no code " +
  "fences around the answer. Text is transcribed, never described; a scan or photograph of text is " +
  "text, not a figure. Only when the page shows a figure (a chart, diagram, photograph or drawing) " +
  "add one short italic line describing that figure. " +
  "Otherwise write no such line: never note that there is no figure, that the page is blank, or how " +
  "the page looks.";

// Changing the prompt changes the output: bump `revision` below.
export const visionPrompt: string = `${common} The image is one page of a document.`;

export interface VisionOptions extends HostedOptions {
  route: VisionRoute;
  /** The model id, as the route names it (e.g. "openai/gpt-5-mini"); the caller's choice. */
  model: string;
  /** Cloudflare account id; required for route "cloudflare-ai-gateway", refused on the others. */
  accountId?: string;
  /** Converter id; default "vision". */
  id?: string;
  /** DPI pages are rendered at; default 150. */
  dpi?: number;
  /** Loads LiteParse; default loadNativePeer. For tests. */
  liteparse?: () => Promise<LiteParseModule | undefined>;
}

const accepts = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif"] as const;

const loadAi = () => loadPeer(aiPeer, () => import("ai"));
const loadProvider = () =>
  loadPeer(openaiCompatiblePeer, () => import("@ai-sdk/openai-compatible"));

export function visionConverter(options: VisionOptions): Converter {
  const id = options.id ?? "vision";
  const gateway = gatewayOf(id, options);
  const { route, model, retention } = gateway;
  const keyEnv = checkKeyEnv(id, options.keyEnv);
  const dpi = options.dpi ?? 150;
  const loadLiteParse = options.liteparse ?? loadNativePeer;

  /** The markdown of one reply and its cost in US dollars, when the route reports it. */
  async function generate(
    key: string,
    prompt: string,
    part: { type: "file"; data: Uint8Array; mediaType: string },
    abortSignal: AbortSignal,
    send: typeof fetch,
  ): Promise<{ markdown: string; cost: number | undefined }> {
    try {
      abortSignal.throwIfAborted();
      const [ai, provider] = await Promise.all([loadAi(), loadProvider()]);
      if (!ai || !provider)
        throw new ConvertError("unavailable", unavailable() ?? "peer missing", { converter: id });
      const openai = provider.createOpenAICompatible({
        name: route,
        baseURL: gateway.baseUrl,
        apiKey: key,
        headers: gateway.headers,
        transformRequestBody: (args) => ({ ...args, ...gateway.body }),
        fetch: send,
      });
      const { text, response } = await ai.generateText({
        model: openai.chatModel(model),
        messages: [{ role: "user", content: [{ type: "text", text: prompt }, part] }],
        maxRetries: 0,
        temperature: 0,
        abortSignal,
        // The reply's body carries `usage.cost`, which the SDK's usage drops.
        include: { responseBody: true },
      });
      return { markdown: stripFence(text), cost: costOf(response.body) };
    } catch (e) {
      throw hostedFailure(id, key, keyEnv, e, ({ body }) => gateway.noZeroHost(body));
    }
  }

  function unavailable(): string | undefined {
    return peerProblem(aiPeer) ?? peerProblem(openaiCompatiblePeer);
  }

  const counts = new WeakMap<ConverterInput, number>();

  async function renderer() {
    const mod = await loadLiteParse();
    if (!mod) {
      const reason = peerProblem(native);
      throw new ConvertError(
        "unavailable",
        `LiteParse could not be loaded${reason === undefined ? "" : `: ${reason}`}`,
        { converter: id },
      );
    }
    return mod;
  }

  async function sourcePages(input: ConverterInput): Promise<number> {
    if (input.mediaType !== "application/pdf") return 1;
    const cached = counts.get(input);
    if (cached !== undefined) return cached;
    if (hasEncrypt(input.bytes)) {
      throw new ConvertError("input_refused", "the PDF is encrypted", { reason: "encrypted" });
    }
    const mod = await renderer();
    try {
      const pages = await pdfPageCount(mod, input.bytes);
      counts.set(input, pages);
      return pages;
    } catch (cause) {
      if (/encrypt|password/i.test(String(cause))) {
        throw new ConvertError("input_refused", "the PDF is encrypted", { reason: "encrypted" });
      }
      throw new ConvertError(
        "convert_failed",
        "the PDF could not be read",
        { converter: id },
        { cause },
      );
    }
  }

  async function renderPages(
    input: ConverterInput,
  ): Promise<{ total: number; shots: { page: number; bytes: Uint8Array }[] }> {
    const mod = await renderer();
    try {
      const target = input.pages ? targetPages(input.pages, await sourcePages(input)) : undefined;
      const parser = new mod.LiteParse({
        ocrEnabled: false,
        extractScreenshots: true,
        imageMode: "off",
        outputFormat: "json",
        quiet: true,
        maxPages: input.limits.maxPages,
        targetPages: target,
        continueOnPageError: true,
        dpi,
      });
      const result = await parser.parse(input.bytes);
      const shots = [...(result.screenshots ?? [])]
        .sort((a, b) => a.pageNum - b.pageNum)
        .flatMap((s) => {
          const bytes = s.imageBuffer;
          return bytes && s.pageNum >= 1 ? [{ page: s.pageNum, bytes }] : [];
        });
      return { total: result.totalPages, shots };
    } catch (cause) {
      if (cause instanceof ConvertError) throw cause;
      if (/encrypt|password/i.test(String(cause))) {
        throw new ConvertError("input_refused", "the PDF is encrypted", { reason: "encrypted" });
      }
      throw new ConvertError("convert_failed", "the PDF pages could not be rendered", {
        converter: id,
      });
    }
  }

  return {
    id,
    // Bump when visionPrompt changes.
    revision: "4",
    accepts,
    leavesMachine: true,
    retention,
    paid: true,
    deterministic: false,
    selectsPages: true,
    options: { route, model, retention },
    async available() {
      const [ai, provider] = await Promise.all([loadAi(), loadProvider()]);
      return ai !== undefined && provider !== undefined;
    },
    async unavailableReason() {
      await Promise.all([loadAi(), loadProvider()]);
      return unavailable();
    },
    async estimate(input): Promise<Estimate> {
      const pages = await sourcePages(input);
      const whole = input.mediaType !== "application/pdf";
      return {
        mediaType: input.mediaType,
        bytes: input.bytes.byteLength,
        pages,
        pagesExact: true,
        calls: whole ? 1 : pages,
        price: quote(`vision:${route}`, model, pages),
      };
    },
    async convert(input): Promise<ConverterResult> {
      const key = readKey(id, keyEnv);
      // One deadline for every page: the call has failed by then, so a later request is paid for nothing.
      const deadline = deadlineOf(input);
      const send = hostedFetch(input, options.fetch, deadline);
      const warnings: Warning[] = [];
      const book = new AnchorBook();
      const pages = new Map<number, string>();
      const isPdf = input.mediaType === "application/pdf";
      let pageCount = 1;
      const costs: (number | undefined)[] = [];
      const ask = async (prompt: string, data: Uint8Array, mediaType: string) => {
        const reply = await generate(
          key,
          prompt,
          { type: "file", data, mediaType },
          deadline,
          send,
        );
        costs.push(reply.cost);
        return reply.markdown;
      };
      if (!isPdf) {
        pages.set(1, await ask(visionPrompt, input.bytes, input.mediaType));
      } else {
        const { total, shots } = await renderPages(input);
        if (shots.length === 0) {
          throw new ConvertError("convert_failed", "no page could be rendered to an image", {
            converter: id,
          });
        }
        const rendered = new Set(shots.map((s) => s.page));
        pageCount = Math.max(total, ...rendered);
        for (let n = 1; n <= pageCount; n++) {
          if (rendered.has(n) || (input.pages && !inPages(input.pages, n))) continue;
          warnings.push({
            code: "page_not_rendered",
            message: `page ${n} could not be rendered to an image and was not sent`,
            anchor: book.add({ page: n }),
          });
        }
        let first: ConvertError | undefined;
        let inARow = 0;
        for (const { page, bytes } of shots) {
          // Two pages failing in a row is the service, not the page: the rest would be refused too.
          if (inARow < 2) {
            try {
              pages.set(page, await ask(visionPrompt, bytes, "image/png"));
              inARow = 0;
              continue;
            } catch (e) {
              const error = e as ConvertError;
              // No status: not the service's answer to this page. A refused key fails every page.
              if (deadline.aborted || error.details?.status === undefined) throw e;
              if (error.details.reason !== undefined) throw e;
              first ??= error;
              inARow++;
            }
          }
          warnings.push({
            code: "page_failed",
            message: `page ${page} was not read: ${first?.message ?? "the service failed"}`,
            anchor: book.add({ page }),
          });
        }
        if (first && pages.size === 0) throw first;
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
      const costUsd = sumOfCosts(costs);
      return {
        tree,
        metadata: { pageCount, ...(costUsd === undefined ? {} : { properties: { costUsd } }) },
        anchors: book.list(),
        warnings,
        assets: [],
      };
    },
  };
}
