import { createHash } from "node:crypto";
import type { RootContent } from "mdast";
import { type AnchorBook, anchorBlock } from "../anchors.ts";
import type { ConverterInput } from "../converter.ts";
import type { Asset, CanonicalDocument, Warning } from "../document.ts";
import { ConvertError, refuse } from "../errors.ts";

/** A file inside another one. */
export interface EmbeddedFile {
  name: string;
  mediaType: string;
  bytes: Uint8Array;
  /** Referenced from the body by content id; kept as an asset only. */
  inline?: boolean;
}

export interface EmbeddedResult {
  /** The heading and the list of names; empty when there are no files. */
  blocks: RootContent[];
  assets: Asset[];
  assetBytes?: Map<string, Uint8Array>;
  children: CanonicalDocument[];
  warnings: Warning[];
}

function errorCode(error: unknown): string {
  return error instanceof ConvertError ? error.code : "convert_failed";
}

/** Lists the files under `heading` and converts each through the pipeline, one level deeper. */
export async function convertEmbedded(
  input: ConverterInput,
  files: readonly EmbeddedFile[],
  book: AnchorBook,
  { heading, converter }: { heading: "Attachments" | "Files"; converter: string },
): Promise<EmbeddedResult> {
  const { maxAttachmentDepth, maxInflatedBytes } = input.limits;
  if (files.reduce((n, f) => n + f.bytes.byteLength, 0) > maxInflatedBytes) {
    throw refuse(
      "maxInflatedBytes",
      `The ${heading.toLowerCase()} are larger than the allowed size.`,
      { converter },
    );
  }
  const warnings: Warning[] = [];
  const assets: Asset[] = [];
  const assetBytes = input.keepAssets ? new Map<string, Uint8Array>() : undefined;
  const children: CanonicalDocument[] = [];
  for (const [i, file] of files.entries()) {
    const id = `att${i + 1}`;
    const sha256 = createHash("sha256").update(file.bytes).digest("hex");
    assets.push({
      id,
      name: file.name,
      mediaType: file.mediaType,
      byteLength: file.bytes.byteLength,
      sha256,
    });
    assetBytes?.set(sha256, file.bytes);
    if (file.inline) continue;
    if (input.depth >= maxAttachmentDepth) {
      warnings.push({
        code: "max_attachment_depth",
        message: `${heading.slice(0, -1)} "${file.name}" was not converted: the attachment depth limit is ${maxAttachmentDepth}.`,
        asset: id,
      });
    } else if (input.convertChild) {
      try {
        const { children: grandchildren, ...child } = await input.convertChild({
          bytes: file.bytes,
          name: file.name,
        });
        children.push({
          ...child,
          asset: id,
          ...(grandchildren ? { children: grandchildren } : {}),
        });
      } catch (error) {
        warnings.push({
          code: "attachment_not_converted",
          message: `${heading.slice(0, -1)} "${file.name}" was not converted (${errorCode(error)}).`,
          asset: id,
        });
      }
    }
  }
  const blocks: RootContent[] = [];
  if (assets.length > 0) {
    const id = book.add({ section: heading.toLowerCase() });
    blocks.push(
      { type: "heading", depth: 2, children: [{ type: "text", value: heading }] },
      {
        type: "list",
        ordered: false,
        spread: false,
        children: assets.map((a) => ({
          type: "listItem",
          spread: false,
          children: [{ type: "paragraph", children: [{ type: "text", value: a.name }] }],
        })),
      },
    );
    for (const block of blocks) anchorBlock(block, id);
  }
  return { blocks, assets, ...(assetBytes ? { assetBytes } : {}), children, warnings };
}
