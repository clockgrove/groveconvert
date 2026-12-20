import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { DocumentMetadata, Warning } from "../document.ts";
import { ConvertError } from "../errors.ts";

type Wasm = typeof import("@firecrawl/pdf-inspector-wasm");

const require = createRequire(import.meta.url);
let loading: Promise<Wasm | undefined> | undefined;

/** Loads the package and instantiates its wasm once; undefined when that fails. */
function load(): Promise<Wasm | undefined> {
  loading ??= (async () => {
    try {
      const entry = require.resolve("@firecrawl/pdf-inspector-wasm");
      const url = pathToFileURL(entry);
      const wasm: Wasm = await import(url.href);
      wasm.initSync({ module: readFileSync(new URL("pdf_inspector_wasm_bg.wasm", url)) });
      return wasm;
    } catch {
      return undefined;
    }
  })();
  return loading;
}

async function wasmOrThrow(): Promise<Wasm> {
  const wasm = await load();
  if (!wasm) {
    throw new ConvertError("convert_failed", "the PDF engine could not be loaded", {
      converter: "pdf",
    });
  }
  return wasm;
}

const encrypted = (message: string) =>
  new ConvertError("input_refused", message, { reason: "encrypted" });

/**
 * A byte search for names that start code or actions. Names inside compressed object
 * streams are invisible to it, so it can miss active content; nothing is ever executed.
 */
const activeContent = /\/(JavaScript|JS|OpenAction|AA|Launch|EmbeddedFile)(?![A-Za-z0-9])/g;

export function activeNames(bytes: Uint8Array): string[] {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  return [...new Set([...text.matchAll(activeContent)].map((m) => m[1] as string))].sort();
}

/** Trailer and cross-reference dictionaries are short; a longer one is not looked at. */
const DICTIONARY_SPAN = 65536;

/** The dictionary that opens at `start` (`<<`), skipping literal strings; undefined if unclosed. */
function dictionaryAt(text: string, start: number): string | undefined {
  let depth = 0;
  const end = Math.min(text.length, start + DICTIONARY_SPAN);
  for (let i = start; i < end; i++) {
    const c = text[i];
    if (c === "(") {
      let nest = 1;
      for (i++; i < end && nest > 0; i++) {
        if (text[i] === "\\") i++;
        else if (text[i] === "(") nest++;
        else if (text[i] === ")") nest--;
      }
      i--;
    } else if (c === "<" && text[i + 1] === "<") {
      depth++;
      i++;
    } else if (c === ">" && text[i + 1] === ">") {
      depth--;
      i++;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return undefined;
}

/**
 * Whether a trailer dictionary, or a cross-reference stream's dictionary that stands in for it,
 * has an `/Encrypt` entry: where the PDF format records encryption. The engine cannot say,
 * since an encrypted file only reads to it as having no readable pages.
 */
export function hasEncrypt(bytes: Uint8Array): boolean {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  const key = /\/Encrypt(?![A-Za-z0-9])/;
  for (const m of text.matchAll(/\btrailer\s*<</g)) {
    const dict = dictionaryAt(text, (m.index ?? 0) + m[0].length - 2);
    if (dict && key.test(dict)) return true;
  }
  for (const m of text.matchAll(/\bobj\s*<</g)) {
    const dict = dictionaryAt(text, (m.index ?? 0) + m[0].length - 2);
    if (dict && /\/Type\s*\/XRef(?![A-Za-z0-9])/.test(dict) && key.test(dict)) return true;
  }
  return false;
}

/** `D:YYYYMMDDHHmmSSOHH'mm'` to RFC 3339; undefined when it does not parse. */
export function pdfDate(raw: string | undefined): string | undefined {
  const m = raw
    ?.trim()
    .match(
      /^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:(Z)|([+-])(\d{2})(?:'?(\d{2})'?)?)?/,
    );
  if (!m) return undefined;
  const [, y, mo = "01", d = "01", h = "00", mi = "00", s = "00", z, sign, oh, om = "00"] = m;
  const zone = z || !sign ? "Z" : `${sign}${oh}:${om}`;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}${zone}`;
  return Number.isNaN(Date.parse(iso)) || Number(mo) > 12 || Number(d) > 31 ? undefined : iso;
}

const marker = /^<!-- Page (\d+) -->[ \t]*$/gm;

/** Markdown of each page keyed by 1-based page number. */
function splitPages(markdown: string): Map<number, string> {
  const pages = new Map<number, string>();
  const found = [...markdown.matchAll(marker)];
  found.forEach((m, i) => {
    const end = found[i + 1]?.index ?? markdown.length;
    pages.set(Number(m[1]), markdown.slice((m.index ?? 0) + m[0].length, end));
  });
  return pages;
}

const parse = (markdown: string): RootContent[] =>
  fromMarkdown(markdown, {
    extensions: [gfm(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  }).children;

export const pdfConverter: Converter = {
  id: "pdf",
  revision: "1",
  accepts: ["application/pdf"],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  available: async () => (await load()) !== undefined,
  async estimate(input): Promise<Estimate> {
    const wasm = await wasmOrThrow();
    if (hasEncrypt(input.bytes)) throw encrypted("the PDF is encrypted");
    try {
      return {
        mediaType: input.mediaType,
        bytes: input.bytes.byteLength,
        pages: wasm.classifyPdf(input.bytes).pageCount,
        pagesExact: true,
      };
    } catch (cause) {
      throw new ConvertError(
        "convert_failed",
        "the PDF could not be read",
        { converter: "pdf" },
        { cause },
      );
    }
  },
  async convert(input: ConverterInput): Promise<ConverterResult> {
    const wasm = await wasmOrThrow();
    if (hasEncrypt(input.bytes)) throw encrypted("the PDF is encrypted");
    let result: ReturnType<Wasm["processPdf"]>;
    try {
      result = wasm.processPdf(input.bytes, {
        includePageMarkers: true,
        profile: "fidelity",
        includeImages: false,
      });
    } catch (cause) {
      const text = String(cause);
      if (/encrypt|password/i.test(text)) throw encrypted("the PDF is encrypted");
      throw new ConvertError(
        "convert_failed",
        "the PDF could not be converted",
        { converter: "pdf" },
        { cause },
      );
    }

    const book = new AnchorBook();
    const tree: Root = { type: "root", children: [] };
    const warnings: Warning[] = [];
    for (const [page, markdown] of splitPages(result.markdown ?? "")) {
      const id = book.add({ page });
      for (const block of parse(markdown)) tree.children.push(anchorBlock(block, id));
    }
    for (const page of result.pagesNeedingOcr) {
      warnings.push({
        code: "needs_ocr",
        message: `page ${page} has no text layer; its text needs OCR`,
        anchor: book.add({ page }),
      });
    }
    const active = activeNames(input.bytes);
    if (active.length > 0) {
      warnings.push({
        code: "active_content_ignored",
        message: `the PDF carries active content (${active.map((n) => `/${n}`).join(", ")}) which was ignored`,
      });
    }

    const properties: Record<string, string> = {};
    for (const key of ["subject", "keywords", "creator", "producer"] as const) {
      if (result[key]) properties[key] = result[key];
    }
    const created = pdfDate(result.creationDate);
    const modified = pdfDate(result.modDate);
    const metadata: Omit<DocumentMetadata, "mediaType"> = {
      ...(result.title ? { title: result.title } : {}),
      ...(result.author ? { authors: [result.author] } : {}),
      ...(created ? { created } : {}),
      ...(modified ? { modified } : {}),
      pageCount: result.pageCount,
      ...(Object.keys(properties).length > 0 ? { properties } : {}),
    };
    return { tree, metadata, anchors: book.list(), warnings, assets: [] };
  },
};
