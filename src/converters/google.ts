import type { DocumentProcessorServiceClient, protos } from "@google-cloud/documentai";
import type { Root, Table } from "mdast";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterResult } from "../converter.ts";
import type { BoundingBox } from "../document.ts";
import { ConvertError } from "../errors.ts";
import {
  type HostedOptions,
  checkKeyEnv,
  checkRetention,
  countPages,
  hostedFailure,
  quote,
  readKey,
  hostedFetch,
} from "../hosted.ts";
import { loadPeer, peerProblem } from "../peers.ts";
import { googlePeer } from "../services/google-document-ai.ts";

export interface GoogleDocumentAiOptions extends HostedOptions {
  /** Layout Parser resource, projects/.../locations/.../processors/... */
  processor: string;
  id?: string;
}

const loadSdk = () => loadPeer(googlePeer, () => import("@google-cloud/documentai"));
type Document = protos.google.cloud.documentai.v1.IDocument;
type Block = protos.google.cloud.documentai.v1.Document.DocumentLayout.IDocumentLayoutBlock;

function bounds(box: Block["boundingBox"]): BoundingBox | undefined {
  const points = box?.normalizedVertices?.length ? box.normalizedVertices : box?.vertices;
  if (!points?.length) return;
  // Zero coordinates can be omitted from the protobuf JSON.
  const xs = points.map((v) => v.x ?? 0);
  const ys = points.map((v) => v.y ?? 0);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function children(block: Block) {
  return (
    block.textBlock?.blocks ??
    block.listBlock?.listEntries?.flatMap((entry) => entry.blocks ?? []) ??
    []
  );
}

function blockText(block: Block) {
  return block.textBlock?.text ?? block.imageBlock?.imageText ?? block.tableBlock?.caption;
}

function cellText(block: Block): string {
  return [blockText(block), ...children(block).map(cellText)].filter(Boolean).join(" ");
}

function layoutTable(table: NonNullable<Block["tableBlock"]>): Table {
  const rows = [...(table.headerRows ?? []), ...(table.bodyRows ?? [])];
  const grid = rows.map((): string[] => []);
  rows.forEach((row, r) => {
    let c = 0;
    for (const cell of row.cells ?? []) {
      while (grid[r]?.[c] !== undefined) c++;
      // Follow LiteParse's 64-column span limit and clip to the supplied rows.
      const width = Math.min(64, Math.max(1, cell.colSpan ?? 1));
      const height = Math.min(rows.length - r, Math.max(1, cell.rowSpan ?? 1));
      for (let i = r; i < r + height; i++) {
        const line = grid[i];
        if (!line) continue;
        for (let j = c; j < c + width; j++) line[j] = "";
        if (i === r) line[c] = (cell.blocks ?? []).map(cellText).join(" ");
      }
      c += width;
    }
  });
  const columns = grid.reduce((n, line) => Math.max(n, line.length), 0);
  return {
    type: "table",
    children: grid.map((line) => ({
      type: "tableRow",
      children: Array.from({ length: columns }, (_, i) => ({
        type: "tableCell",
        children: [{ type: "text", value: line[i] ?? "" }],
      })),
    })),
  };
}

function layout(document: Document, maxPages: number): ConverterResult {
  const tree: Root = { type: "root", children: [] };
  const book = new AnchorBook();
  let pageCount = document.pages?.length ?? 0;

  function visit(block: Block, parentPage: number, parentBox?: BoundingBox) {
    const page = block.pageSpan?.pageStart || parentPage;
    if (page > maxPages) return;
    pageCount = Math.max(pageCount, page, block.pageSpan?.pageEnd ?? 0);
    const bbox = bounds(block.boundingBox) ?? (page === parentPage ? parentBox : undefined);
    const anchor = () => book.add(bbox ? { page, bbox } : { page });
    const text = blockText(block);
    if (text?.trim()) {
      const content = [{ type: "text" as const, value: text }];
      const kind = block.textBlock?.type;
      if (kind === "title" || kind?.startsWith("heading")) {
        const level = /^heading-([1-5])$/.exec(kind)?.[1];
        const depth = kind === "title" ? 1 : (Number(level ?? 2) as 1 | 2 | 3 | 4 | 5);
        tree.children.push(anchorBlock({ type: "heading", depth, children: content }, anchor()));
      } else tree.children.push(anchorBlock({ type: "paragraph", children: content }, anchor()));
    }
    for (const child of children(block)) visit(child, page, bbox);
    if (!block.tableBlock) return;
    const node = layoutTable(block.tableBlock);
    if (node.children.length) tree.children.push(anchorBlock(node, anchor()));
  }

  for (const block of document.documentLayout?.blocks ?? []) visit(block, 1);
  return {
    tree,
    anchors: book.list(),
    metadata: pageCount ? { pageCount: Math.min(pageCount, maxPages) } : {},
    warnings: [],
    assets: [],
  };
}

export function googleDocumentAiConverter(options: GoogleDocumentAiOptions): Converter {
  const id = options.id ?? googlePeer.converter;
  const keyEnv = checkKeyEnv(id, options.keyEnv);
  const retention = checkRetention(id, options.retention);
  if (retention !== "provider-terms")
    throw new ConvertError("invalid_input", `${id} requires retention: "provider-terms"`, {
      converter: id,
      option: "retention",
    });
  const { processor } = options;
  const location =
    /^projects\/[a-zA-Z0-9-]+\/locations\/([a-z0-9-]+)\/processors\/[a-zA-Z0-9-]+(?:\/processorVersions\/[a-zA-Z0-9][a-zA-Z0-9._-]*)?$/.exec(
      processor,
    )?.[1];
  if (!location)
    throw new ConvertError("invalid_input", `${id} needs a Layout Parser processor resource name`, {
      converter: id,
      option: "processor",
    });
  const apiEndpoint = `${location}-documentai.googleapis.com`;
  return {
    id,
    revision: "2",
    accepts: ["application/pdf", "image/png", "image/jpeg"],
    leavesMachine: true,
    paid: true,
    deterministic: false,
    retention,
    options: { processor, retention },
    async available() {
      return (await loadSdk()) !== undefined;
    },
    async unavailableReason() {
      await loadSdk();
      return peerProblem(googlePeer);
    },
    async estimate(input) {
      const { pages, pagesExact } = await countPages(input);
      return {
        mediaType: input.mediaType,
        bytes: input.bytes.byteLength,
        pages,
        pagesExact,
        calls: 1,
        price: quote(googlePeer.converter, processor, pages),
      };
    },
    async convert(input) {
      const token = readKey(id, keyEnv);
      const sdk = await loadSdk();
      if (!sdk)
        throw new ConvertError(
          "unavailable",
          peerProblem(googlePeer) ?? `${googlePeer.name} could not be loaded`,
          { converter: id },
        );
      // The REST fallback accepts a fetch-based auth client. Supplying it prevents
      // GoogleAuth from discovering credentials or refreshing the caller's token.
      let status: number | undefined;
      const send = hostedFetch(input, options.fetch);
      const auth = {
        async getRequestHeaders() {
          return new Headers({ authorization: `Bearer ${token}` });
        },
        async fetch(url: string, init: RequestInit) {
          const headers = new Headers(init.headers);
          (await this.getRequestHeaders()).forEach((value, key) => headers.set(key, value));
          const reply = await send(url, {
            ...init,
            headers,
            redirect: "error",
          });
          status = reply.status;
          return reply;
        },
      };
      const client = new sdk.DocumentProcessorServiceClient({
        apiEndpoint,
        fallback: true,
        auth: auth as unknown as DocumentProcessorServiceClient["auth"],
      });
      try {
        const [reply] = await client.processDocument(
          {
            name: processor,
            rawDocument: { content: input.bytes, mimeType: input.mediaType },
            processOptions: { layoutConfig: { returnBoundingBoxes: true } },
          },
          { timeout: input.limits.timeoutMs, retry: null },
        );
        if (!reply.document?.documentLayout)
          throw new ConvertError("convert_failed", `${id} returned no document layout`, {
            converter: id,
          });
        return layout(reply.document, input.limits.maxPages);
      } catch (e) {
        throw hostedFailure(id, token, keyEnv, status === 401 || status === 403 ? { status } : e);
      } finally {
        await client.close();
      }
    },
  };
}
