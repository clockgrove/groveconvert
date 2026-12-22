import type { PhrasingContent, Root } from "mdast";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import { readJsonTranscript } from "../captions.ts";
import { decodeText } from "../text.ts";
import { captionsResult } from "./captions.ts";

/** Fence language by media type, for the types whose text is always shown as it stands. */
const typed: Record<string, string> = {
  "application/json": "json",
  "application/xml": "xml",
  "application/yaml": "yaml",
};

/** Fence language of source files and logs by extension; empty for one with no language. */
const languages: Record<string, string> = {
  ...{ jsonl: "jsonl", ndjson: "jsonl", log: "", toml: "toml", ini: "ini", cfg: "ini", conf: "" },
  ...{ properties: "properties", env: "", sql: "sql", css: "css", scss: "scss", less: "less" },
  ...{ js: "js", mjs: "js", cjs: "js", jsx: "jsx", ts: "ts", mts: "ts", cts: "ts", tsx: "tsx" },
  ...{ py: "python", rb: "ruby", go: "go", rs: "rust", java: "java", kt: "kotlin", cs: "csharp" },
  ...{ c: "c", h: "c", cc: "cpp", cpp: "cpp", hpp: "cpp", swift: "swift", php: "php", pl: "perl" },
  ...{ sh: "sh", bash: "bash", zsh: "zsh", ps1: "powershell", bat: "bat", lua: "lua", r: "r" },
  ...{ scala: "scala", dart: "dart", ex: "elixir", exs: "elixir", hs: "haskell", vue: "vue" },
  ...{
    tf: "hcl",
    proto: "protobuf",
    graphql: "graphql",
    diff: "diff",
    patch: "diff",
    tex: "latex",
  },
};

/** Whether most lines are laid out by hand, with indents or wide gaps, so that joining them would break the text. */
function laidOut(lines: string[]): boolean {
  const full = lines.filter((l) => l.trim() !== "");
  return full.filter((l) => /^(?:\t| {2,})\S|\S(?:\t| {3,})\S/.test(l)).length * 2 > full.length;
}

/** Text with its web addresses as links; as plain text each would be written with escapes. */
export function withLinks(text: string): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  let at = 0;
  for (const { 0: url, index } of text.matchAll(/\bhttps?:\/\/[^\s<>"]*[\w/=#&%-]/gi)) {
    if (index > at) out.push({ type: "text", value: text.slice(at, index) });
    out.push({ type: "link", url, children: [{ type: "text", value: url }] });
    at = index + url.length;
  }
  if (at < text.length) out.push({ type: "text", value: text.slice(at) });
  return out;
}

/** Plain text, logs, JSON, XML, YAML and source code. Prose becomes paragraphs; the rest one code block. */
export const textConverter: Converter = {
  id: "text",
  revision: "2",
  accepts: ["text/plain", ...Object.keys(typed)],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  async available() {
    return true;
  },
  async estimate({ mediaType, bytes }: ConverterInput): Promise<Estimate> {
    const size = bytes.byteLength;
    return { mediaType, bytes: size, pages: Math.ceil(size / 3000) || 1, pagesExact: false };
  },
  async convert({ bytes, hints, mediaType, name }: ConverterInput): Promise<ConverterResult> {
    const text = decodeText(bytes, hints.encoding)
      .replace(/^\uFEFF/, "")
      .replace(/\r\n?/g, "\n");
    const transcript = readJsonTranscript(text);
    if (transcript) return captionsResult(transcript);
    const extension = /\.([a-z0-9]+)$/i.exec(name ?? "")?.[1]?.toLowerCase() ?? "";
    const lines = text.split("\n");
    const language = Object.hasOwn(languages, extension) ? languages[extension] : typed[mediaType];
    const tree: Root = { type: "root", children: [] };
    if (text.trim() === "") {
      // Nothing to show.
    } else if (language !== undefined || laidOut(lines)) {
      const value = text.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
      tree.children.push({ type: "code", lang: language || null, value });
    } else {
      let block: string[] = [];
      for (const line of [...lines.map((l) => l.trim()), ""]) {
        if (line !== "") block.push(line);
        else if (block.length > 0) {
          tree.children.push({ type: "paragraph", children: withLinks(block.join("\n")) });
          block = [];
        }
      }
    }
    return { tree, anchors: [], warnings: [], assets: [] };
  },
};
