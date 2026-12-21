import { createHash } from "node:crypto";
import type { Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { ConverterInput, ConverterResult } from "../converter.ts";
import { ConvertError, refuse } from "../errors.ts";

interface Chunk {
  content: string;
  blocks: {
    type: string;
    content: string;
    bbox: { page: number; left: number; top: number; width: number; height: number };
    image_url?: string | null;
  }[];
}

type LoadImage = (url: string) => Promise<{ bytes: Uint8Array; mediaType: string } | undefined>;

export async function mapReducto(
  chunks: Chunk[],
  input: ConverterInput,
  loadImage: LoadImage,
): Promise<ConverterResult> {
  const book = new AnchorBook();
  const tree: Root = { type: "root", children: [] };
  const assets: ConverterResult["assets"] = [];
  const warnings: ConverterResult["warnings"] = [];
  const assetBytes = new Map<string, Uint8Array>();
  let figure = 0;

  function append(content: string, ...anchors: string[]) {
    const parsed = fromMarkdown(content, {
      extensions: [gfm()],
      mdastExtensions: [gfmFromMarkdown()],
    });
    for (const node of parsed.children) tree.children.push(anchorBlock(node, ...anchors));
  }

  for (const chunk of chunks) {
    // Chunk content repeats the blocks but lacks their locations.
    if (chunk.blocks.length === 0) append(chunk.content);
    for (const block of chunk.blocks) {
      const { page, left, top, width, height } = block.bbox;
      if (
        !Number.isInteger(page) ||
        page < 1 ||
        ![left, top, width, height, left + width, top + height].every(Number.isFinite) ||
        width < 0 ||
        height < 0
      ) {
        throw new ConvertError("convert_failed", "Reducto returned an invalid bounding box");
      }
      if (page > input.limits.maxPages) {
        throw refuse(
          "maxPages",
          `Reducto returned page ${page}, above the limit of ${input.limits.maxPages}`,
        );
      }
      const anchor = book.add({ page, bbox: [left, top, left + width, top + height] });
      append(block.content, anchor);
      if (block.type !== "Figure") continue;

      const id = `figure-${++figure}`;
      const image = block.image_url ? await loadImage(block.image_url) : undefined;
      if (!image) {
        warnings.push({ code: "image_missing", message: `No image available for ${id}`, anchor });
        continue;
      }
      const { bytes, mediaType } = image;
      if (bytes.byteLength > input.limits.maxBytes) {
        warnings.push({
          code: "asset_over_limit",
          message: `${id} exceeds the maxBytes limit of ${input.limits.maxBytes} bytes`,
          anchor,
        });
        continue;
      }
      const extension = mediaType.slice("image/".length).replace(/[^a-z0-9]/gi, "") || "bin";
      const name = `page-${page}-${id}.${extension}`;
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      assets.push({ id, name, mediaType, byteLength: bytes.byteLength, sha256, anchor });
      if (input.keepAssets) assetBytes.set(sha256, bytes);
      tree.children.push(
        anchorBlock(
          {
            type: "paragraph",
            children: [{ type: "image", alt: "Figure", url: name }],
          },
          anchor,
        ),
      );
    }
  }
  return {
    tree,
    anchors: book.list(),
    warnings,
    assets,
    ...(input.keepAssets ? { assetBytes } : {}),
  };
}
