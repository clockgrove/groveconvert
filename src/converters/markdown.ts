import { frontmatter } from "micromark-extension-frontmatter";
import { math } from "../math-syntax.ts";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { parse } from "yaml";
import { AnchorBook } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { DocumentMetadata, Warning } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { headingText } from "../plain.ts";
import { decodeText } from "../text.ts";
import { anchorSections, toRfc3339 } from "./html.ts";
import { readRawHtml } from "./markdown-html.ts";

const mediaType = "text/markdown";

type Metadata = Omit<DocumentMetadata, "mediaType">;

const strings = (value: unknown): string[] | undefined => {
  const list = Array.isArray(value) ? value : [value];
  const out = list.filter((v): v is string => typeof v === "string" && v.trim() !== "");
  return out.length > 0 && out.length === list.length ? out.map((v) => v.trim()) : undefined;
};

const dateText = (value: unknown): string | undefined =>
  value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString().replace(".000Z", "Z")
    : typeof value === "string"
      ? toRfc3339(value)
      : undefined;

/** Undefined, with a warning, when the block is not frontmatter but text between two rules. */
function readFrontmatter(source: string, warnings: Warning[]): Metadata | undefined {
  const metadata: Metadata = {};
  let data: unknown;
  try {
    data = parse(source, { maxAliasCount: 10, customTags: [], schema: "core" });
  } catch {
    warnings.push({ code: "frontmatter_invalid", message: "The frontmatter is not valid YAML." });
    return undefined;
  }
  if (source.trim() === "") return metadata;
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    warnings.push({ code: "frontmatter_invalid", message: "The frontmatter is not a mapping." });
    return undefined;
  }
  const properties: Record<string, string | number | boolean | string[]> = {};
  for (const [key, value] of Object.entries(data)) {
    const lower = key.toLowerCase();
    if (lower === "title" && typeof value === "string" && value.trim()) {
      metadata.title = value.trim();
    } else if ((lower === "authors" || lower === "author") && strings(value)) {
      metadata.authors = [...(metadata.authors ?? []), ...(strings(value) ?? [])];
    } else if ((lower === "language" || lower === "lang") && typeof value === "string" && value) {
      metadata.language = value;
    } else if ((lower === "date" || lower === "created") && dateText(value)) {
      metadata.created ??= dateText(value);
    } else if (lower === "modified" && dateText(value)) {
      metadata.modified = dateText(value);
    } else if (typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) {
      properties[key] = value as string | number | boolean;
    } else if (Array.isArray(value) && value.every((v) => typeof v === "string")) {
      properties[key] = value as string[];
    } else if (value instanceof Date) {
      properties[key] = dateText(value) ?? value.toISOString();
    } else {
      warnings.push({
        code: "frontmatter_value_dropped",
        message: `The frontmatter key "${key}" has a value that cannot be kept.`,
      });
    }
  }
  if (Object.keys(properties).length > 0) metadata.properties = properties;
  return metadata;
}

function parseMarkdown(text: string, withFrontmatter: boolean) {
  return fromMarkdown(text, {
    extensions: [gfm(), math(), ...(withFrontmatter ? [frontmatter(["yaml"])] : [])],
    mdastExtensions: [
      gfmFromMarkdown(),
      mathFromMarkdown(),
      ...(withFrontmatter ? [frontmatterFromMarkdown(["yaml"])] : []),
    ],
  });
}

export const markdownConverter: Converter = {
  id: "markdown",
  revision: "6",
  accepts: [mediaType],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  async available() {
    return true;
  },
  async estimate(input: ConverterInput): Promise<Estimate> {
    const bytes = input.bytes.byteLength;
    return { mediaType, bytes, pages: Math.max(1, Math.ceil(bytes / 3000)), pagesExact: false };
  },
  async convert(input: ConverterInput): Promise<ConverterResult> {
    try {
      const text = decodeText(input.bytes, input.hints.encoding);
      let tree = parseMarkdown(text, true);
      const warnings: Warning[] = [];
      let metadata: Metadata = {};
      const yamlNode = tree.children.find((c) => c.type === "yaml");
      if (yamlNode) {
        const read = readFrontmatter(yamlNode.value, warnings);
        if (read) {
          metadata = read;
          tree.children = tree.children.filter((c) => c !== yamlNode);
        } else {
          // The empty line keeps the closing rule from making the text above it a heading.
          const close = text.lastIndexOf("---", yamlNode.position?.end.offset);
          tree = parseMarkdown(`${text.slice(0, close)}\n${text.slice(close)}`, false);
        }
      }
      warnings.push(...readRawHtml(tree));
      if (!metadata.title) {
        const h1 = tree.children.find((c) => c.type === "heading" && c.depth === 1);
        const title = h1?.type === "heading" ? headingText(h1) : "";
        if (title) metadata.title = title;
      }
      const book = new AnchorBook();
      anchorSections(tree, book);
      return { tree, metadata, anchors: book.list(), warnings, assets: [] };
    } catch (cause) {
      throw new ConvertError(
        "convert_failed",
        "The markdown could not be converted.",
        { converter: "markdown" },
        { cause },
      );
    }
  },
};
