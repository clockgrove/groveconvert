import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "../math-syntax.ts";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { Asset, Warning } from "../document.ts";
import { ConvertError } from "../errors.ts";
import {
  type HostedOptions,
  checkKeyEnv,
  checkRetention,
  countPages,
  dataUrl,
  hostedFailure,
  quote,
  readKey,
  hostedFetch,
} from "../hosted.ts";
import { loadPeer, peerProblem } from "../peers.ts";
import { mistralPeer } from "../services/mistral-ocr.ts";

export interface MistralOcrOptions extends HostedOptions {
  /** OCR model; default "mistral-ocr-latest". */
  model?: string;
  /** Converter id; default "mistral-ocr". */
  id?: string;
  /** API base URL; default the SDK's. */
  serverURL?: string;
}

type Sdk = typeof import("@mistralai/mistralai");

const require = createRequire(import.meta.url);

const loadSdk = (): Promise<Sdk | undefined> =>
  loadPeer(mistralPeer, () => import(pathToFileURL(require.resolve(mistralPeer.name)).href));

const accepts = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/avif"];

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const round = (n: number): number => Math.round(n * 100) / 100;
const safe = (s: string): string => s.replace(/[^A-Za-z0-9_.-]/g, "_");

const byExtension: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
  gif: "image/gif",
};

/** Bytes and media type of an `imageBase64` value, which is a data URL or bare base64. */
function decodeImage(value: string, id: string): { bytes: Uint8Array; mediaType: string } {
  const m = /^data:([^;,]+)?(?:;[^,]*)?,(.*)$/s.exec(value);
  const ext = /\.([A-Za-z0-9]+)$/.exec(id)?.[1]?.toLowerCase() ?? "";
  return {
    bytes: new Uint8Array(Buffer.from(m ? (m[2] ?? "") : value, "base64")),
    mediaType: m?.[1] ?? byExtension[ext] ?? "application/octet-stream",
  };
}

interface OcrPage {
  index: number;
  markdown: string;
  images: {
    id: string;
    topLeftX: number | null;
    topLeftY: number | null;
    bottomRightX: number | null;
    bottomRightY: number | null;
    imageBase64?: string | null | undefined;
  }[];
  dimensions: { dpi: number } | null;
}

function visitImages(node: RootContent | Root, rename: Map<string, string>): void {
  if (node.type === "image" && rename.has(node.url)) node.url = rename.get(node.url) as string;
  if ("children" in node) for (const child of node.children) visitImages(child, rename);
}

function mapPages(pages: OcrPage[], input: ConverterInput): ConverterResult {
  const book = new AnchorBook();
  const tree: Root = { type: "root", children: [] };
  const warnings: Warning[] = [];
  const assets: Asset[] = [];
  const assetBytes = new Map<string, Uint8Array>();
  const used = new Set<string>();

  pages.forEach((page, i) => {
    const n = i + 1;
    const pageAnchor = book.add({ page: n });
    const rename = new Map<string, string>();
    for (const image of page.images) {
      if (image.imageBase64 == null || image.imageBase64 === "") {
        warnings.push({
          code: "image_missing",
          message: `image ${image.id} on page ${n} came without its bytes`,
          anchor: pageAnchor,
        });
        continue;
      }
      const { bytes, mediaType } = decodeImage(image.imageBase64, image.id);
      if (bytes.byteLength > input.limits.maxBytes) {
        warnings.push({
          code: "asset_over_limit",
          message: `image ${image.id} on page ${n} (${bytes.byteLength} bytes) was left out: it passes the maxBytes limit of ${input.limits.maxBytes} bytes`,
          anchor: pageAnchor,
        });
        continue;
      }
      let name = `page-${n}-${safe(image.id)}`;
      while (used.has(name)) name = `_${name}`;
      used.add(name);
      const { topLeftX: x0, topLeftY: y0, bottomRightX: x1, bottomRightY: y1 } = image;
      const dpi = page.dimensions?.dpi;
      const boxed = [x0, y0, x1, y1].every((v) => typeof v === "number") && dpi && dpi > 0;
      const scale = boxed ? 72 / (dpi as number) : 1;
      const anchor = boxed
        ? book.add({
            page: n,
            bbox: [
              round((x0 as number) * scale),
              round((y0 as number) * scale),
              round((x1 as number) * scale),
              round((y1 as number) * scale),
            ],
          })
        : pageAnchor;
      const hash = sha256(bytes);
      assets.push({
        id: `p${n}-${safe(image.id)}`,
        name,
        mediaType,
        byteLength: bytes.byteLength,
        sha256: hash,
        anchor,
      });
      if (input.keepAssets) assetBytes.set(hash, bytes);
      rename.set(image.id, name);
    }
    if (page.markdown.trim() === "") return;
    const parsed = fromMarkdown(page.markdown, {
      extensions: [gfm(), math()],
      mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
    });
    visitImages(parsed, rename);
    for (const node of parsed.children) tree.children.push(anchorBlock(node, pageAnchor));
  });

  return {
    tree,
    metadata: { pageCount: pages.length },
    anchors: book.list(),
    warnings,
    assets,
    ...(input.keepAssets ? { assetBytes } : {}),
  };
}

export function mistralOcrConverter(options: MistralOcrOptions): Converter {
  const id = options.id ?? "mistral-ocr";
  const model = options.model ?? "mistral-ocr-latest";
  const keyEnv = checkKeyEnv(id, options.keyEnv);
  const retention = checkRetention(id, options.retention);
  if (retention !== "provider-terms") {
    throw new ConvertError(
      "invalid_input",
      `${id}: the Mistral API has no per-request zero-data-retention option, so documents are kept under your Mistral account's terms; pass retention: "provider-terms" to accept them`,
      { converter: id, option: "retention" },
    );
  }
  return {
    id,
    revision: "2",
    accepts,
    leavesMachine: true,
    paid: true,
    deterministic: false,
    retention,
    options: { model, retention },
    async available() {
      return (await loadSdk()) !== undefined;
    },
    async unavailableReason() {
      await loadSdk();
      return peerProblem(mistralPeer);
    },
    async estimate(input: ConverterInput): Promise<Estimate> {
      const { pages, pagesExact } = await countPages(input);
      return {
        mediaType: input.mediaType,
        bytes: input.bytes.byteLength,
        pages,
        pagesExact,
        calls: 1,
        // Priced by the model, so a custom `id` keeps its price.
        price: quote("mistral-ocr", model, pages),
      };
    },
    async convert(input: ConverterInput): Promise<ConverterResult> {
      const key = readKey(id, keyEnv);
      const sdk = await loadSdk();
      if (sdk === undefined) {
        throw new ConvertError(
          "unavailable",
          peerProblem(mistralPeer) ?? `${mistralPeer.name} could not be loaded`,
          { converter: id },
        );
      }
      let pages: OcrPage[];
      try {
        const client = new sdk.Mistral({
          apiKey: key,
          ...(options.serverURL ? { serverURL: options.serverURL } : {}),
          httpClient: new sdk.HTTPClient({ fetcher: hostedFetch(input, options.fetch) }),
          retryConfig: { strategy: "none" },
          timeoutMs: input.limits.timeoutMs,
        });
        const url = dataUrl(input.mediaType, input.bytes);
        const response = await client.ocr.process({
          model,
          document:
            input.mediaType === "application/pdf"
              ? { type: "document_url", documentUrl: url }
              : { type: "image_url", imageUrl: url },
          includeImageBase64: true,
        });
        pages = response.pages;
      } catch (e) {
        throw hostedFailure(id, key, keyEnv, e);
      }
      try {
        return mapPages(pages.slice(0, input.limits.maxPages), input);
      } catch (e) {
        throw hostedFailure(id, key, keyEnv, e);
      }
    },
  };
}
