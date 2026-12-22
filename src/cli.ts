#!/usr/bin/env node
import { createReadStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { chunk, cite, outline } from "./chunk.ts";
import { type ConvertOptions, convert, version } from "./convert.ts";
import type { CanonicalDocument } from "./document.ts";
import { ConvertError } from "./errors.ts";
import { serve } from "./mcp.ts";

const help = `Usage: groveconvert [options] <file>
       groveconvert mcp [--root <dir>]...

Converts a file to Markdown on standard output. Warnings go to standard error.
Nothing leaves this machine. With - as the file, reads standard input.

Output:
  --json               the whole document as JSON: Markdown, metadata, anchors, warnings, attachments
  --outline            the headings, each with its offset and place
  --chunks             pieces for a search index, one JSON object per line
  --max-chars <n>      most characters in a chunk (default 2000)
  -o, --output <file>  write to a file

Input:
  --pages <list>       pages, slides or sheets to convert, such as 1-3,7,12-
  --name <name>        file name to go by; its extension tells text formats apart
  --encoding <label>   encoding of a text file, such as windows-1252
  --article            only the main text of a web page, without menus and footers
  --url <address>      where a web page came from, to write its links in full
  --tessdata <dir>     folder of Tesseract data for OCR in other languages
  --language <codes>   OCR languages, such as eng+deu (needs --tessdata)
  --timeout <seconds>  time limit (default 60)

  --help, --version

groveconvert mcp serves the files under each --root (default: the current folder)
to an agent over the Model Context Protocol, on standard input and output.

Exit status: 0 converted, 1 the file could not be converted, 2 wrong usage.
`;

class UsageError extends Error {}

function wholeNumber(option: string, text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  if (!/^[1-9]\d{0,8}$/.test(text)) throw new UsageError(`${option} takes a whole number above 0`);
  return Number(text);
}

function read(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: "boolean" },
        outline: { type: "boolean" },
        chunks: { type: "boolean" },
        "max-chars": { type: "string" },
        output: { type: "string", short: "o" },
        pages: { type: "string" },
        name: { type: "string" },
        encoding: { type: "string" },
        article: { type: "boolean" },
        url: { type: "string" },
        tessdata: { type: "string" },
        language: { type: "string" },
        timeout: { type: "string" },
        root: { type: "string", multiple: true },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean" },
      },
    });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

/** Each document's warnings, the attachments' under their names. */
function* warningsOf(doc: CanonicalDocument, label: string): Generator<string> {
  const byId = new Map(doc.anchors.map((a) => [a.id, a]));
  for (const w of doc.warnings) {
    const anchor = w.anchor === undefined ? undefined : byId.get(w.anchor);
    yield `${label}: ${w.code}: ${w.message}${anchor ? ` (${cite([anchor])})` : ""}`;
  }
  for (const [i, child] of (doc.children ?? []).entries()) {
    yield* warningsOf(child, `${label}: attachment ${i + 1}`);
  }
}

async function run(argv: string[]): Promise<number> {
  const { values: v, positionals } = read(argv);
  if (v.help) {
    process.stdout.write(help);
    return 0;
  }
  if (v.version) {
    process.stdout.write(`${version()}\n`);
    return 0;
  }
  const timeout = wholeNumber("--timeout", v.timeout);
  const options: ConvertOptions = {
    ...(timeout === undefined ? {} : { limits: { timeoutMs: timeout * 1000 } }),
    ...(v.tessdata === undefined && v.language === undefined
      ? {}
      : { ocr: { tessdataPath: v.tessdata, language: v.language } }),
  };
  if (positionals[0] === "mcp" && positionals.length === 1) {
    await serve({ roots: v.root ?? ["."], options });
    return 0;
  }
  const [file] = positionals;
  if (file === undefined || positionals.length > 1) throw new UsageError("name one file");
  if (v.root) throw new UsageError("--root belongs to groveconvert mcp");
  if ([v.json, v.outline, v.chunks].filter(Boolean).length > 1) {
    throw new UsageError("choose one of --json, --outline and --chunks");
  }
  if (v.url !== undefined && !URL.canParse(v.url)) {
    throw new UsageError("--url takes a whole address, such as https://example.com/page");
  }
  const maxChars = wholeNumber("--max-chars", v["max-chars"]);
  if (maxChars !== undefined && !v.chunks) throw new UsageError("--max-chars needs --chunks");

  const name = v.name ?? (file === "-" ? undefined : basename(file));
  const doc = await convert(file === "-" ? process.stdin : createReadStream(file), {
    ...options,
    ...(name === undefined ? {} : { name }),
    ...(v.pages === undefined ? {} : { pages: v.pages }),
    ...(v.article ? { converter: "article" } : {}),
    hints: { encoding: v.encoding, url: v.url },
  });
  for (const line of warningsOf(doc, file)) console.error(line);
  let out = doc.markdown;
  if (v.json) out = `${JSON.stringify(doc)}\n`;
  else if (v.outline) {
    out = outline(doc)
      .map((o) => `${o.start}\t${"#".repeat(o.level)} ${o.title}\t${cite(o.anchors)}\n`)
      .join("");
  } else if (v.chunks) {
    out = chunk(doc, maxChars === undefined ? {} : { maxChars })
      .map((c) => `${JSON.stringify({ ...c, cite: cite(c.anchors) })}\n`)
      .join("");
  } else if (doc.children?.length) {
    console.error(
      `${file}: ${doc.children.length} attachment(s) were converted; --json and --chunks include them`,
    );
  }
  if (v.output === undefined) process.stdout.write(out);
  else await writeFile(v.output, out);
  return 0;
}

// The reader of a pipe, such as `head`, may stop early.
process.stdout.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EPIPE") process.exit(0);
  throw e;
});

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (e) {
  if (e instanceof UsageError) {
    console.error(`${e.message}\nTry: groveconvert --help`);
    process.exitCode = 2;
  } else if (e instanceof ConvertError) {
    const { reasons, ...details } = e.details;
    console.error(`${e.code}: ${e.message} ${JSON.stringify(details)}`);
    if (reasons) console.error(JSON.stringify(reasons));
    process.exitCode = 1;
  } else if ((e as NodeJS.ErrnoException).code) {
    console.error((e as Error).message);
    process.exitCode = 1;
  } else throw e;
}
