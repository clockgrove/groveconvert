import type { Block } from "@aws-sdk/client-textract";
import type { List, ListItem, Root, RootContent, Table } from "mdast";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterResult } from "../converter.ts";
import { ConvertError } from "../errors.ts";
import {
  type HostedOptions,
  checkKeyEnv,
  checkRetention,
  countPages,
  hostedFailure,
  quote,
  readKey,
  deadlineOf,
  hostedFetch,
} from "../hosted.ts";
import { loadPeer, peerProblem } from "../peers.ts";
import { textractPeer } from "../services/textract.ts";
import { gfmTable } from "./csv.ts";

export interface TextractOptions extends Omit<HostedOptions, "keyEnv"> {
  region: string;
  accessKeyIdEnv: string;
  secretAccessKeyEnv: string;
  sessionTokenEnv?: string;
  id?: string;
}

const loadSdk = () => loadPeer(textractPeer, () => import("@aws-sdk/client-textract"));

function overlap(a: Block, b: Block): number {
  const { Left: ax, Top: ay, Width: aw, Height: ah } = a.Geometry?.BoundingBox ?? {};
  const { Left: bx, Top: by, Width: bw, Height: bh } = b.Geometry?.BoundingBox ?? {};
  if (
    ax === undefined ||
    ay === undefined ||
    !aw ||
    !ah ||
    bx === undefined ||
    by === undefined ||
    !bw ||
    !bh
  )
    return 0;
  const w = Math.min(ax + aw, bx + bw) - Math.max(ax, bx);
  const h = Math.min(ay + ah, by + bh) - Math.max(ay, by);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (aw * ah + bw * bh - w * h);
}

function mapBlocks(blocks: Block[], pageCount: number, maxPages: number): ConverterResult {
  const tree: Root = { type: "root", children: [] };
  const book = new AnchorBook();
  const byId = new Map(blocks.filter((b) => b.Id).map((b) => [b.Id, b]));
  const children = (block: Block) =>
    (block.Relationships ?? [])
      .filter((r) => r.Type === "CHILD")
      .flatMap((r) => r.Ids ?? [])
      .map((id) => byId.get(id))
      .filter((b) => b !== undefined);

  function* walk(block: Block, stopAtText = false): Generator<Block> {
    const seen = new Set<Block>();
    const stack = [block];
    while (stack.length) {
      const next = stack.pop();
      if (!next || seen.has(next)) continue;
      seen.add(next);
      yield next;
      if (stopAtText && (next.Text || next.SelectionStatus)) continue;
      for (const child of children(next).reverse()) stack.push(child);
    }
  }

  function text(block: Block): string {
    const words: string[] = [];
    for (const next of walk(block, true)) {
      if (next.Text) words.push(next.Text);
      else if (next.SelectionStatus)
        words.push(next.SelectionStatus === "SELECTED" ? "[x]" : "[ ]");
    }
    return words.join(" ");
  }

  function table(block: Block): Table | undefined {
    const cells = children(block).filter((b) => b.BlockType === "CELL");
    if (!cells.length) return;
    cells.sort(
      (a, b) =>
        (a.RowIndex ?? 1) - (b.RowIndex ?? 1) || (a.ColumnIndex ?? 1) - (b.ColumnIndex ?? 1),
    );
    const rows = new Map<number, string[]>();
    let width = 0;
    for (const cell of cells) {
      const index = cell.RowIndex ?? 1;
      const row = rows.get(index) ?? [];
      row.push(text(cell));
      rows.set(index, row);
      width = Math.max(width, row.length);
    }
    // Textract supplies even empty cells. Don't inflate a malformed sparse grid.
    if (rows.size * width > cells.length * 2) throw new Error("Invalid table");
    return gfmTable([...rows.values()], width);
  }

  const nested = new Set<Block>();
  const layouts = blocks.filter((b) => b.BlockType?.startsWith("LAYOUT_"));
  for (const layout of layouts) for (const child of children(layout)) nested.add(child);
  const tables = new Set(blocks.filter((b) => b.BlockType === "TABLE"));
  const pagesWithLayout = new Set(layouts.map((b) => b.Page ?? 1));
  // A layout table may reference LINEs sharing WORDs with a TABLE's cells.
  // Reserve those matches before considering overlapping boxes.
  const owner = new Map<Block, Block>();
  for (const table of tables) for (const part of walk(table)) owner.set(part, table);
  const matches = new Map<Block, Block>();
  const layoutTables = layouts.filter((b) => b.BlockType === "LAYOUT_TABLE");
  for (const layout of layoutTables) {
    for (const part of walk(layout)) {
      const table = owner.get(part);
      if (table && (table.Page ?? 1) === (layout.Page ?? 1) && tables.delete(table)) {
        matches.set(layout, table);
        break;
      }
    }
  }
  for (const table of tables) {
    let best: Block | undefined;
    let score = 0;
    for (const layout of layoutTables) {
      if (matches.has(layout) || (layout.Page ?? 1) !== (table.Page ?? 1)) continue;
      const area = overlap(layout, table);
      if (area > score) {
        best = layout;
        score = area;
      }
    }
    if (best) {
      matches.set(best, table);
      tables.delete(table);
    }
  }

  function locate(source: Block, block: Block, page: number) {
    const {
      Left: x,
      Top: y,
      Width: w,
      Height: h,
    } = source.Geometry?.BoundingBox ?? block.Geometry?.BoundingBox ?? {};
    return book.add(
      x !== undefined && y !== undefined && w !== undefined && h !== undefined
        ? { page, bbox: [x, y, x + w, y + h] }
        : { page },
    );
  }

  const listed = new Set<Block>();
  function append(block: Block) {
    const page = block.Page ?? 1;
    if (page > maxPages) return;
    if (block.BlockType === "LAYOUT_LIST") {
      const list: List = { type: "list", ordered: false, spread: false, children: [] };
      for (const item of children(block)) {
        const itemPage = item.Page ?? page;
        if (listed.has(item) || itemPage > maxPages) continue;
        listed.add(item);
        const value = text(item);
        if (!value) continue;
        list.children.push(
          anchorBlock<ListItem>(
            {
              type: "listItem",
              spread: false,
              children: [{ type: "paragraph", children: [{ type: "text", value }] }],
            },
            locate(item, block, itemPage),
          ),
        );
      }
      if (list.children.length) tree.children.push(list);
      return;
    }
    const source = matches.get(block) ?? block;
    const grid = source.BlockType === "TABLE" ? table(source) : undefined;
    const value = grid ? "" : text(block) || text(source);
    if (!grid && !value) return;
    const id = locate(source, block, page);
    const depth =
      block.BlockType === "LAYOUT_TITLE"
        ? 1
        : block.BlockType === "LAYOUT_SECTION_HEADER"
          ? 2
          : undefined;
    tree.children.push(
      anchorBlock<RootContent>(
        grid ??
          (depth
            ? { type: "heading", depth, children: [{ type: "text", value }] }
            : { type: "paragraph", children: [{ type: "text", value }] }),
        id,
      ),
    );
  }
  for (const block of blocks) {
    if (nested.has(block)) continue;
    if (
      block.BlockType?.startsWith("LAYOUT_") ||
      (block.BlockType === "LINE" && !pagesWithLayout.has(block.Page ?? 1))
    )
      append(block);
  }
  for (const block of tables) append(block);
  return { tree, anchors: book.list(), metadata: { pageCount }, assets: [], warnings: [] };
}

export function textractConverter(options: TextractOptions): Converter {
  const { id = "textract", region } = options;
  const access = checkKeyEnv(id, options.accessKeyIdEnv);
  const secret = checkKeyEnv(id, options.secretAccessKeyEnv);
  const session =
    options.sessionTokenEnv === undefined ? undefined : checkKeyEnv(id, options.sessionTokenEnv);
  const retention = checkRetention(id, options.retention);
  if (retention !== "provider-terms")
    throw new ConvertError("invalid_input", `${id} requires retention: "provider-terms"`, {
      converter: id,
      option: "retention",
    });
  if (typeof region !== "string" || !/^[a-z]{2}(-[a-z]+)+-\d+$/.test(region))
    throw new ConvertError("invalid_input", "Invalid AWS region", {
      converter: id,
      option: "region",
    });
  const endpoint = `https://textract.${region}.amazonaws.com${region.startsWith("cn-") ? ".cn" : ""}`;
  return {
    id,
    revision: "2",
    accepts: ["application/pdf", "image/jpeg", "image/png"],
    leavesMachine: true,
    paid: true,
    deterministic: false,
    retention,
    options: { region, retention },
    async available() {
      return (await loadSdk()) !== undefined;
    },
    async unavailableReason() {
      await loadSdk();
      return peerProblem(textractPeer);
    },
    async estimate(input) {
      const count = await countPages(input);
      return {
        mediaType: input.mediaType,
        bytes: input.bytes.byteLength,
        ...count,
        calls: 1,
        price: quote("textract", "*", count.pages),
      };
    },
    async convert(input) {
      const credentials = {
        accessKeyId: readKey(id, access),
        secretAccessKey: readKey(id, secret),
        sessionToken: session ? readKey(id, session) : undefined,
      };
      const sdk = await loadSdk();
      if (!sdk)
        throw new ConvertError(
          "unavailable",
          peerProblem(textractPeer) ?? "Textract SDK unavailable",
          { converter: id },
        );
      const signal = deadlineOf(input);
      const send = hostedFetch(input, options.fetch, signal);
      try {
        const client = new sdk.TextractClient({
          region,
          endpoint,
          credentials,
          maxAttempts: 1,
          requestHandler: {
            async handle(request: {
              method: string;
              path: string;
              headers: Record<string, string>;
              body: string;
            }) {
              const response = await send(endpoint + request.path, {
                method: request.method,
                headers: request.headers,
                body: request.body,
                signal,
                redirect: "error",
              });
              return {
                response: {
                  statusCode: response.status,
                  headers: Object.fromEntries(response.headers),
                  body: new Uint8Array(await response.arrayBuffer()),
                },
              };
            },
          },
        });
        const result = await client.send(
          new sdk.AnalyzeDocumentCommand({
            Document: { Bytes: input.bytes },
            FeatureTypes: ["LAYOUT", "TABLES"],
          }),
          { abortSignal: signal },
        );
        if (!Array.isArray(result.Blocks)) throw new Error("Missing Textract Blocks");
        return mapBlocks(result.Blocks, result.DocumentMetadata?.Pages ?? 1, input.limits.maxPages);
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata
          ?.httpStatusCode;
        throw hostedFailure(
          id,
          "",
          access,
          Object.assign(new Error("Textract analysis failed"), { status }),
        );
      }
    },
  };
}
