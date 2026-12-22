import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  ConvertError,
  type Converter,
  type ConvertOptions,
  convert,
  detectMediaType,
  estimate,
  memoryCache,
} from "../src/index.ts";
import { type BenchmarkFile, type Case, cases } from "./cases.ts";
import { hosted } from "./converters.ts";
import { type Scores, score, scoreNames } from "./score.ts";

export interface Result {
  file: string;
  /** The converter that ran, without its revision. */
  converter: string;
  ms: number;
  scores?: Scores;
  /** US dollars, when the service reports it. */
  costUsd?: number;
  /** Why there are no scores. */
  error?: string;
}

/** Scores by `converter/file`. */
export type Baseline = Record<string, Scores>;

/** How far a score may fall below the baseline: OCR differs a little between machines. */
export const tolerance = 0.02;

const files = new URL("files/", import.meta.url);
export const baselineFile = fileURLToPath(new URL("baseline.json", import.meta.url));

/** The files `converter` accepts; every file when undefined. */
async function filesFor(
  converter: Converter | undefined,
): Promise<{ entry: BenchmarkFile; c: Case; bytes: Uint8Array }[]> {
  const out: { entry: BenchmarkFile; c: Case; bytes: Uint8Array }[] = [];
  for (const c of cases) {
    for (const entry of c.files) {
      const bytes = new Uint8Array(await readFile(new URL(entry.file, files)));
      const type = await detectMediaType(bytes, entry.file);
      if (!converter || converter.accepts.includes(type)) out.push({ entry, c, bytes });
    }
  }
  return out;
}

const optionsFor = (converter: Converter | undefined, id: string | undefined): ConvertOptions => ({
  ...(id === undefined ? {} : { converter: id }),
  ...(converter === undefined ? {} : { converters: [converter] }),
  // A cached reply would hide the time and the cost of the call.
  cache: memoryCache(),
});

/** Converts every file with one converter, or with the default for its type, and scores each. */
export async function runBenchmark(
  converter?: Converter,
  { concurrency = 3 }: { concurrency?: number } = {},
): Promise<Result[]> {
  const todo = await filesFor(converter);
  const results = new Array<Result>(todo.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < todo.length; i = next++) {
      const { entry, c, bytes } = todo[i] as (typeof todo)[number];
      const options = optionsFor(converter?.leavesMachine ? converter : undefined, converter?.id);
      const started = performance.now();
      try {
        const doc = await convert(bytes, { ...options, name: entry.file });
        const cost = doc.metadata.properties?.costUsd;
        results[i] = {
          file: entry.file,
          converter: doc.producer.converter.replace(/@.*$/, ""),
          ms: Math.round(performance.now() - started),
          scores: score(doc, c, entry.place),
          ...(typeof cost === "number" ? { costUsd: cost } : {}),
        };
      } catch (e) {
        if (!(e instanceof ConvertError)) throw e;
        results[i] = {
          file: entry.file,
          converter: converter?.id ?? "default",
          ms: Math.round(performance.now() - started),
          error: `${e.code}: ${e.message}`,
        };
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}

export const keyOf = (r: Result): string => `${r.converter}/${r.file}`;

/** Every score that fell below the baseline, and every baseline file that no longer converts. */
export function regressions(results: Result[], baseline: Baseline): string[] {
  const out: string[] = [];
  const byKey = new Map(results.map((r) => [keyOf(r), r]));
  for (const [key, before] of Object.entries(baseline)) {
    const now = byKey.get(key)?.scores;
    if (!now) {
      out.push(`${key}: no scores; the baseline has them`);
      continue;
    }
    for (const name of scoreNames) {
      const was = before[name];
      const is = now[name] ?? 0;
      if (was !== undefined && is < was - tolerance)
        out.push(`${key}: ${name} fell from ${was} to ${is}`);
    }
  }
  return out;
}

export async function readBaseline(): Promise<Baseline> {
  return JSON.parse(await readFile(baselineFile, "utf8")) as Baseline;
}

function report(results: Result[]): string {
  const width = Math.max(...results.map((r) => keyOf(r).length));
  const cell = (value: number | undefined) =>
    (value === undefined ? "-" : (value * 100).toFixed(1)).padStart(8);
  const line = (label: string, scores: Scores, ms: number, cost?: number) =>
    `${label.padEnd(width)}${scoreNames.map((n) => cell(scores[n])).join("")}${String(ms).padStart(8)}${cost === undefined ? "" : `  $${cost}`}`;
  const lines = [
    `${"".padEnd(width)}${[...scoreNames, "ms"].map((n) => n.padStart(8)).join("")}`,
    ...results.map((r) =>
      r.scores
        ? line(keyOf(r), r.scores, r.ms, r.costUsd)
        : `${keyOf(r).padEnd(width)}  ${r.error}`,
    ),
  ];
  const scored = results.filter((r) => r.scores);
  if (scored.length > 0) {
    const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
    const means = Object.fromEntries(
      scoreNames.map((n) => {
        const values = scored.flatMap((r) => r.scores?.[n] ?? []);
        return [n, values.length === 0 ? undefined : mean(values)];
      }),
    ) as unknown as Scores;
    lines.push(line("mean", means, Math.round(mean(scored.map((r) => r.ms)))));
  }
  return lines.join("\n");
}

/** What a hosted run sends and costs, by the converter's own estimate. */
async function quote(converter: Converter): Promise<string> {
  const todo = await filesFor(converter);
  let usd = 0;
  let unknown = 0;
  for (const { entry, bytes } of todo) {
    const { price } = await estimate(bytes, {
      ...optionsFor(converter, converter.id),
      name: entry.file,
    });
    if (price === undefined || price === "unknown") unknown++;
    else usd += price.usd;
  }
  const names = todo.map((t) => t.entry.file).join(", ");
  return `${converter.id} would upload ${todo.length} files (${names}) for about $${usd.toFixed(4)}${unknown > 0 ? `, plus ${unknown} files at an unknown price` : ""}. Add --upload to send them.`;
}

const local = ["liteparse", "pdf"];

async function main(argv: string[]): Promise<number> {
  const named: string[] = [];
  let update = false;
  let upload = false;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--update") update = true;
    else if (argv[i] === "--upload") upload = true;
    else if (argv[i] === "--json") json = true;
    else if (argv[i] === "--converter" && argv[i + 1]) named.push(argv[++i] as string);
    else throw new Error(`unknown or incomplete argument ${argv[i]}`);
  }
  const results: Result[] = named.length === 0 ? await runBenchmark() : [];
  for (const id of named) {
    const build = hosted[id];
    if (build) {
      const converter = build(process.env);
      if (upload) results.push(...(await runBenchmark(converter, { concurrency: 1 })));
      else console.log(await quote(converter));
    } else if (local.includes(id)) {
      const { liteparseConverter, pdfConverter } = await import("../src/index.ts");
      results.push(...(await runBenchmark(id === "pdf" ? pdfConverter : liteparseConverter)));
    } else {
      throw new Error(
        `no converter ${id}; choose from ${[...local, ...Object.keys(hosted)].join(", ")}`,
      );
    }
  }
  if (results.length === 0) return 0;
  console.log(json ? JSON.stringify(results, null, 2) : report(results));
  if (named.length > 0) return 0;
  if (update) {
    const baseline: Baseline = {};
    for (const r of results) if (r.scores) baseline[keyOf(r)] = r.scores;
    await writeFile(baselineFile, `${JSON.stringify(baseline, null, 2)}\n`);
    return 0;
  }
  const worse = regressions(results, await readBaseline());
  for (const problem of worse) console.error(problem);
  return worse.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      process.exitCode = 2;
    },
  );
}
