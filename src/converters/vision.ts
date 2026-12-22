import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "../math-syntax.ts";
import type { Root, RootContent } from "mdast";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { Retention, Warning } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { inPages, targetPages } from "../pages.ts";
import {
  checkKeyEnv,
  checkRetention,
  countPages,
  type HostedOptions,
  deadlineOf,
  hostedFailure,
  hostedFetch,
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

export type VisionRoute = "vercel-ai-gateway" | "openrouter" | "cloudflare-ai-gateway";

const baseUrls: Record<VisionRoute, (accountId: string | undefined) => string> = {
  "vercel-ai-gateway": () => "https://ai-gateway.vercel.sh/v1",
  openrouter: () => "https://openrouter.ai/api/v1",
  "cloudflare-ai-gateway": (accountId) =>
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`,
};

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

/** The request body each route needs on top of the chat completion. */
function routeBody(route: VisionRoute, retention: Retention): Record<string, unknown> {
  if (retention === "provider-terms" || route === "cloudflare-ai-gateway") return {};
  return route === "vercel-ai-gateway"
    ? { providerOptions: { gateway: { zeroDataRetention: true } } }
    : { provider: { zdr: true } };
}

/** The request headers each route needs: Cloudflare is told not to log, and for zero retention not to cache. */
function routeHeaders(route: VisionRoute, retention: Retention): Record<string, string> {
  if (route !== "cloudflare-ai-gateway") return {};
  return retention === "zero"
    ? { "cf-aig-collect-log": "false", "cf-aig-skip-cache": "true" }
    : { "cf-aig-collect-log": "false" };
}

/** Whether a failed reply says the route has no zero-data-retention host for the model. */
function noZdrHost(route: VisionRoute, body: string | undefined): boolean {
  if (body === undefined) return false;
  return route === "vercel-ai-gateway"
    ? body.includes("no_zdr_providers_available")
    : /data policy/i.test(body);
}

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

function stripFence(text: string): string {
  const m = /^\s*```(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(text);
  return (m ? (m[1] ?? "") : text).trim();
}

export function visionConverter(options: VisionOptions): Converter {
  const id = options.id ?? "vision";
  const { route, model } = options;
  if (!Object.hasOwn(baseUrls, route)) {
    throw new ConvertError(
      "unavailable",
      `${id} route must be "vercel-ai-gateway", "openrouter" or "cloudflare-ai-gateway"`,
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
  const { accountId } = options;
  if (route === "cloudflare-ai-gateway") {
    if (typeof accountId !== "string" || !/^[0-9a-f]{32}$/i.test(accountId)) {
      throw new ConvertError(
        "invalid_input",
        `${id} route "cloudflare-ai-gateway" needs accountId, the 32-character Cloudflare account id`,
        { converter: id, option: "accountId" },
      );
    }
    // Cloudflare turns zero data retention on for other makers' models in the gateway's settings, not per request.
    if (checkRetention(id, options.retention) === "zero" && !model.startsWith("@cf/")) {
      throw new ConvertError(
        "invalid_input",
        `${id} cannot promise zero retention for ${model} through Cloudflare; choose a model Cloudflare hosts itself, whose id starts with @cf/, or pass retention: "provider-terms" to accept the provider's terms`,
        { converter: id, option: "retention" },
      );
    }
  } else if (accountId !== undefined) {
    throw new ConvertError(
      "invalid_input",
      `${id} accountId applies only to route "cloudflare-ai-gateway"`,
      { converter: id, option: "accountId" },
    );
  }
  const keyEnv = checkKeyEnv(id, options.keyEnv);
  const retention = checkRetention(id, options.retention);
  const dpi = options.dpi ?? 150;
  const loadLiteParse = options.liteparse ?? loadNativePeer;

  const classify = ({ body }: { body?: string }): ConvertError | undefined =>
    retention === "zero" && noZdrHost(route, body)
      ? new ConvertError(
          "unavailable",
          `${id}: ${route} has no zero-data-retention host for ${model}; choose a model that has one, or pass retention: "provider-terms" to accept the provider's retention terms`,
          { converter: id, reason: "no_zdr_host", route, model },
        )
      : undefined;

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
      const extra = routeBody(route, retention);
      const openai = provider.createOpenAICompatible({
        name: route,
        baseURL: baseUrls[route](accountId),
        apiKey: key,
        headers: routeHeaders(route, retention),
        transformRequestBody: (args) => ({ ...args, ...extra }),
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
      const cost = (response.body as { usage?: { cost?: unknown } } | undefined)?.usage?.cost;
      return {
        markdown: stripFence(text),
        cost: typeof cost === "number" && Number.isFinite(cost) ? cost : undefined,
      };
    } catch (e) {
      throw hostedFailure(id, key, keyEnv, e, classify);
    }
  }

  function unavailable(): string | undefined {
    return peerProblem(aiPeer) ?? peerProblem(openaiCompatiblePeer);
  }

  async function renderPages(
    input: ConverterInput,
  ): Promise<{ total: number; shots: { page: number; bytes: Uint8Array }[] }> {
    const mod = await loadLiteParse();
    if (!mod) {
      const reason = peerProblem(native);
      throw new ConvertError(
        "unavailable",
        `LiteParse could not be loaded${reason === undefined ? "" : `: ${reason}`}`,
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
        ...(input.pages ? { targetPages: targetPages(input.pages, input.limits) } : {}),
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
    revision: "3",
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
      const { pages, pagesExact } = await countPages(input);
      const whole = input.mediaType !== "application/pdf";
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
        const last = Math.min(Math.max(total, ...rendered), input.limits.maxPages);
        pageCount = Math.max(last, ...rendered);
        for (let n = 1; n <= last; n++) {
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
      // The cost is recorded only when every reply reported one, so it is never a partial sum.
      const known = costs.filter((c): c is number => c !== undefined);
      const costUsd =
        known.length > 0 && known.length === costs.length
          ? Math.round(known.reduce((a, b) => a + b, 0) * 1e9) / 1e9
          : undefined;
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
