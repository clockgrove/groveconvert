import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import type {
  AnalyzeResultOutput,
  BoundingRegionOutput,
  DocumentIntelligenceClient,
  DocumentIntelligenceClientOptions,
  DocumentSpanOutput,
} from "@azure-rest/ai-document-intelligence";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import { assetOverLimit } from "../asset-limits.ts";
import { type AzureOptions, azureSettings, runAzure } from "../azure.ts";
import type { Converter, ConverterInput, ConverterResult } from "../converter.ts";
import type { Asset, BoundingBox, Warning } from "../document.ts";
import { ConvertError, refuse } from "../errors.ts";
import { countPages } from "../hosted.ts";
import { loadPeer, peerProblem } from "../peers.ts";
import { azureDocumentPeer } from "../services/azure-document-intelligence.ts";

export type AzureDocumentIntelligenceOptions = AzureOptions;
type Sdk = typeof import("@azure-rest/ai-document-intelligence");
const loadSdk = () => loadPeer<Sdk>(azureDocumentPeer, () => import(azureDocumentPeer.name));
const id = "azure-document-intelligence";
const model = "prebuilt-layout";

// Keep the SDK's URL construction, authentication and parsing on the injected transport.
function transport(
  fetch: typeof globalThis.fetch,
): DocumentIntelligenceClientOptions["httpClient"] {
  return {
    async sendRequest(request) {
      const response = await fetch(request.url, {
        method: request.method,
        headers: request.headers.toJSON(),
        body: request.body instanceof Uint8Array ? Buffer.from(request.body) : undefined,
      });
      const h = new Headers(response.headers);
      const headers = {
        get: (name: string) => h.get(name) ?? undefined,
        has: (name: string) => h.has(name),
        set: (name: string, value: string | boolean | number) => h.set(name, String(value)),
        delete: (name: string) => h.delete(name),
        toJSON: () => Object.fromEntries(h),
        [Symbol.iterator]: () => h.entries(),
      };
      const common = { request, status: response.status, headers };
      return request.streamResponseStatusCodes && response.body
        ? { ...common, readableStreamBody: Readable.from(response.body) }
        : { ...common, bodyAsText: await response.text() };
    },
  };
}

function box(polygon: number[], scale: number): BoundingBox | undefined {
  if (!polygon?.length || polygon.length % 2) return;
  const x = polygon.filter((_, i) => i % 2 === 0);
  const y = polygon.filter((_, i) => i % 2 === 1);
  return [
    Math.min(...x) * scale,
    Math.min(...y) * scale,
    Math.max(...x) * scale,
    Math.max(...y) * scale,
  ];
}

async function figureBytes(
  client: DocumentIntelligenceClient,
  operationId: string,
  figureId: string,
  limit: number,
) {
  const response = await client
    .path(
      "/documentModels/{modelId}/analyzeResults/{resultId}/figures/{figureId}",
      model,
      operationId,
      figureId,
    )
    .get()
    .asNodeStream();
  if (response.status !== "200" || !response.body) throw { status: Number(response.status) };
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) return;
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

async function layout(
  result: AnalyzeResultOutput,
  input: ConverterInput,
  client: DocumentIntelligenceClient,
  operationId: string,
): Promise<ConverterResult> {
  const { pages, content } = result;
  if (pages.length > input.limits.maxPages)
    throw refuse("maxPages", "Azure layout exceeds the page limit");
  const tree = fromMarkdown(content, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const book = new AnchorBook();
  const scales = new Map<number, number>();
  const ranges: { start: number; end: number; ids: string[] }[] = [];
  function link(spans: DocumentSpanOutput[], ids: string[]) {
    for (const { offset, length } of spans) {
      if (length > 0) ranges.push({ start: offset, end: offset + length, ids });
    }
  }
  for (const page of pages) {
    scales.set(page.pageNumber, page.unit === "inch" ? 72 : 1);
    link(page.spans, [book.add({ page: page.pageNumber })]);
  }
  function region({ pageNumber: page, polygon }: BoundingRegionOutput) {
    const bbox = box(polygon, scales.get(page) ?? 1);
    return book.add(bbox ? { page, bbox } : { page });
  }
  for (const table of result.tables ?? [])
    link(table.spans, table.boundingRegions?.map(region) ?? []);
  const assets: Asset[] = [];
  const warnings: Warning[] = [];
  const assetBytes = new Map<string, Uint8Array>();
  let remaining = input.limits.maxInflatedBytes;
  for (const figure of result.figures ?? []) {
    const ids = figure.boundingRegions?.map(region) ?? [];
    link(figure.spans, ids);
    if (!figure.id || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(figure.id)) continue;
    const name = `figure-${figure.id}.png`;
    const asset: Asset = { id: figure.id, name, mediaType: "image/png", anchor: ids[0] };
    assets.push(asset);
    if (!input.keepAssets) continue;
    const bytes = await figureBytes(
      client,
      operationId,
      figure.id,
      Math.min(input.limits.maxBytes, input.limits.maxInflatedBytes),
    );
    const hash = bytes && createHash("sha256").update(bytes).digest("hex");
    if (!bytes || !hash || (bytes.length > remaining && !assetBytes.has(hash))) {
      warnings.push(
        assetOverLimit(asset, `Figure ${name} exceeded the asset byte limit`, asset.anchor),
      );
      continue;
    }
    asset.byteLength = bytes.length;
    asset.sha256 = hash;
    if (!assetBytes.has(hash)) {
      remaining -= bytes.length;
      assetBytes.set(hash, bytes);
    }
  }

  // Match spans before canonical serialization changes whitespace and offsets.
  ranges.sort((a, b) => a.start - b.start);
  let next = 0;
  let active: typeof ranges = [];
  for (const node of tree.children) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    while (next < ranges.length && ranges[next]!.start < end) active.push(ranges[next++]!);
    active = active.filter((r) => r.end > start);
    for (const range of active) anchorBlock(node, ...range.ids);
  }
  return {
    tree,
    metadata: pages.length ? { pageCount: pages.length } : {},
    anchors: book.list(),
    assets,
    warnings,
    assetBytes,
  };
}

export function azureDocumentIntelligenceConverter(
  options: AzureDocumentIntelligenceOptions,
): Converter {
  const settings = azureSettings(id, options);
  return {
    id,
    revision: "3",
    accepts: ["application/pdf", "image/png", "image/jpeg", "image/bmp", "image/tiff"],
    leavesMachine: true,
    paid: true,
    deterministic: false,
    retention: "provider-terms",
    options: { ...settings.options, model },
    async available() {
      return (await loadSdk()) !== undefined;
    },
    async unavailableReason() {
      await loadSdk();
      return peerProblem(azureDocumentPeer);
    },
    async estimate(input) {
      return {
        mediaType: input.mediaType,
        bytes: input.bytes.byteLength,
        ...(input.mediaType === "image/tiff"
          ? { pages: 1, pagesExact: false }
          : await countPages(input)),
        calls: settings.options.operationId === undefined ? 2 : 1,
        price: "unknown",
      };
    },
    async convert(input) {
      const sdk = await loadSdk();
      if (!sdk)
        throw new ConvertError(
          "unavailable",
          peerProblem(azureDocumentPeer) ?? "Document Intelligence SDK unavailable",
          { converter: id },
        );
      return runAzure<AnalyzeResultOutput>(settings, input, ({ endpoint, key, fetch }) => {
        const client = sdk.default(
          endpoint,
          { key },
          { httpClient: transport(fetch), retryOptions: { maxRetries: 0 } },
        );
        client.pipeline.removePolicy({ name: "redirectPolicy" });
        return {
          async submit() {
            const reply = await client.path("/documentModels/{modelId}:analyze", model).post({
              contentType: "application/octet-stream",
              body: input.bytes,
              queryParameters: {
                outputContentFormat: "markdown",
                stringIndexType: "utf16CodeUnit",
                output: ["figures"],
              },
            });
            if (sdk.isUnexpected(reply))
              throw { status: Number(reply.status), error: reply.body?.error };
            return {
              location: reply.headers["operation-location"],
              retryAfter: reply.headers["retry-after"]?.toString(),
            };
          },
          async poll(operationId) {
            const reply = await client
              .path("/documentModels/{modelId}/analyzeResults/{resultId}", model, operationId)
              .get();
            if (sdk.isUnexpected(reply))
              throw { status: Number(reply.status), error: reply.body?.error };
            return {
              status: reply.body.status,
              result: reply.body.analyzeResult,
              error: reply.body.error,
              retryAfter: reply.headers["retry-after"]?.toString(),
            };
          },
          finish: (result, operationId) => layout(result, input, client, operationId),
        };
      });
    },
  };
}
