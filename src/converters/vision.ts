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
  "fences around the answer. Text is transcribed, never described; a scan or photograph of text is " +
  "text, not a figure. Only when the page shows a figure (a chart, diagram, photograph or drawing) " +
  "add one short italic line describing that figure. " +
  "Otherwise write no such line: never note that there is no figure, that the page is blank, or how " +
  "the page looks.";

// Changing either prompt changes the output: bump `revision` below.
export const visionPrompt: string = `${common} The image is one page of a document.`;
export const visionPdfPrompt: string =
  `${common} The file is a whole PDF. Begin each page with a line "<!-- page N -->", ` +
  "where N is the page number counted from 1.";

/** The request body each route needs on top of the chat completion. */
function routeBody(route: VisionRoute, pdf: boolean): Record<string, unknown> {
  if (route === "vercel-ai-gateway") {
    return { providerOptions: { gateway: { zeroDataRetention: true } } };
  }
  return {
    provider: { zdr: true },
    // The PDF goes to the model as a file; no paid parser turns it into text first.
    ...(pdf ? { plugins: [{ id: "file-parser", pdf: { engine: "native" } }] } : {}),
  };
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

/**
 * Splits a whole-PDF reply at its page markers; `pages` is null when it has no marker in 1..`max`.
 * Markers outside that range are dropped, their text kept on the page before, and listed in `bad`;
 * `text` is the reply without them.
 */
function splitPages(
  text: string,
  max: number,
): { pages: Map<number, string> | null; bad: number[]; text: string } {
  const all = [...text.matchAll(marker)];
  const bad: number[] = [];
  for (const m of all) {
    const n = Number(m[1]);
    if (n < 1 || n > max) bad.push(n);
  }
  const kept = all.filter((m) => {
    const n = Number(m[1]);
    return n >= 1 && n <= max;
  });
  const clean = (t: string) =>
    t.replace(marker, (line, n) => (bad.includes(Number(n)) ? "" : line));
  if (kept.length === 0) return { pages: null, bad, text: clean(text).trim() };
  const pages = new Map<number, string>();
  kept.forEach((m, i) => {
    const n = Number(m[1]);
    const start = (m.index ?? 0) + m[0].length;
    const end = kept[i + 1]?.index ?? text.length;
    const body = clean(text.slice(start, end)).trim();
    const preamble = i === 0 ? clean(text.slice(0, m.index ?? 0)).trim() : "";
    const chunk = preamble === "" ? body : `${preamble}\n\n${body}`;
    pages.set(n, pages.has(n) ? `${pages.get(n)}\n\n${chunk}` : chunk);
  });
  return { pages, bad, text };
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

  const classify = ({ body }: { body?: string }): ConvertError | undefined =>
    noZdrHost(route, body)
      ? new ConvertError(
          "unavailable",
          `${id}: ${route} has no zero-data-retention host for ${model}; choose a model that has one`,
          { converter: id, reason: "no_zdr_host", route, model },
        )
      : undefined;

  /** The markdown of one reply and its cost in US dollars, when the route reports it. */
  async function generate(
    key: string,
    input: ConverterInput,
    prompt: string,
    part: { type: "file"; data: Uint8Array; mediaType: string },
  ): Promise<{ markdown: string; cost: number | undefined }> {
    try {
      const [ai, provider] = await Promise.all([loadAi(), loadProvider()]);
      if (!ai || !provider)
        throw new ConvertError("unavailable", unavailable() ?? "peer missing", { converter: id });
      const extra = routeBody(route, part.mediaType === "application/pdf");
      const openai = provider.createOpenAICompatible({
        name: route,
        baseURL: baseUrls[route],
        apiKey: key,
        transformRequestBody: (args) => ({ ...args, ...extra }),
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
      const { text, response } = await ai.generateText({
        model: openai.chatModel(model),
        messages: [{ role: "user", content: [{ type: "text", text: prompt }, part] }],
        maxRetries: 0,
        temperature: 0,
        abortSignal: AbortSignal.timeout(input.limits.timeoutMs),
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

  /**
   * Fails when the route's model metadata says the model takes no file input. When the metadata
   * cannot be read, the request goes ahead and the provider's own error decides.
   */
  async function checkReadsPdf(input: ConverterInput): Promise<void> {
    const url = `${baseUrls[route]}/models/${model.split("/").map(encodeURIComponent).join("/")}/endpoints`;
    let modalities: unknown;
    try {
      const res = await (options.fetch ?? globalThis.fetch)(url, {
        signal: AbortSignal.timeout(input.limits.timeoutMs),
      });
      if (!res.ok) return;
      const json = (await res.json()) as {
        data?: { architecture?: { input_modalities?: unknown } };
      };
      modalities = json.data?.architecture?.input_modalities;
    } catch {
      return;
    }
    if (Array.isArray(modalities) && !modalities.includes("file")) {
      throw new ConvertError(
        "unavailable",
        `${id}: ${model} on ${route} cannot read PDFs, so pdf mode cannot use it; choose a model that reads PDFs or leave pdf off to send each page as an image`,
        { converter: id, reason: "pdf_unsupported", route, model },
      );
    }
  }

  function unavailable(): string | undefined {
    return peerProblem(aiPeer) ?? peerProblem(openaiCompatiblePeer);
  }

  async function renderPages(
    input: ConverterInput,
  ): Promise<{ total: number; shots: { page: number; bytes: Uint8Array }[] }> {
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
      const shots = [...(result.screenshots ?? [])]
        .sort((a, b) => a.pageNum - b.pageNum)
        .flatMap((s) => {
          const bytes = s.imageBuffer ?? (s.imageBytes ? Uint8Array.from(s.imageBytes) : undefined);
          return bytes && s.pageNum >= 1 ? [{ page: s.pageNum, bytes }] : [];
        });
      return { total: result.totalPages, shots };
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
    revision: "2",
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
      let pageCount = 1;
      const costs: (number | undefined)[] = [];
      const ask = async (prompt: string, data: Uint8Array, mediaType: string) => {
        const reply = await generate(key, input, prompt, { type: "file", data, mediaType });
        costs.push(reply.cost);
        return reply.markdown;
      };
      if (!isPdf) {
        pages.set(1, await ask(visionPrompt, input.bytes, input.mediaType));
      } else if (pdfMode) {
        if (hasEncrypt(input.bytes)) {
          throw new ConvertError("input_refused", "the PDF is encrypted", { reason: "encrypted" });
        }
        await checkReadsPdf(input);
        const text = await ask(visionPdfPrompt, input.bytes, "application/pdf");
        // The page count is measured from the PDF; the model's reply is untrusted and never sets it.
        const { pages: counted } = await countPages(input);
        pageCount = Math.max(1, counted);
        const split = splitPages(text, pageCount);
        for (const n of split.bad) {
          warnings.push({
            code: "page_marker_out_of_range",
            message: `the model's reply marked page ${n}, outside the PDF's ${pageCount} pages; its text is kept on the page before`,
            anchor: book.add({ page: 1 }),
          });
        }
        if (split.pages) {
          for (const [n, md] of split.pages) pages.set(n, md);
        } else {
          pages.set(1, split.text);
          warnings.push({
            code: "pages_unmarked",
            message: "the model's reply had no page markers; all of it is placed on page 1",
            anchor: book.add({ page: 1 }),
          });
        }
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
          if (rendered.has(n)) continue;
          warnings.push({
            code: "page_not_rendered",
            message: `page ${n} could not be rendered to an image and was not sent`,
            anchor: book.add({ page: n }),
          });
        }
        for (const { page, bytes } of shots) {
          pages.set(page, await ask(visionPrompt, bytes, "image/png"));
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
