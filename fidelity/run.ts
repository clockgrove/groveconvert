import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { type Manifest, type ManifestEntry, validateManifest } from "../corpus/check.ts";
import { cacheDir, fetchEntry, insideRepository, runConvert } from "../corpus/run.ts";
import { type CanonicalDocument, defaultLimits } from "../src/index.ts";
import { type Format, formats, type Reference, readReferences } from "./reference.ts";
import { type Scores, score, scoreNames, type Tally } from "./score.ts";

/** What one document scored, and each item it missed. */
export interface Result {
  format: Format;
  /** The converter that ran, without its revision. */
  converter: string;
  scores: Scores;
  misses: string[];
}

/** Results by corpus id. */
export type Results = Record<string, Result>;

/** How far a score may fall below the baseline: OCR differs a little between machines. */
export const tolerance = 0.02;

export const baselineFile = fileURLToPath(new URL("baseline.json", import.meta.url));
export const resultsFile = fileURLToPath(new URL("RESULTS.md", import.meta.url));

const share = ({ got, of }: Tally): number => (of === 0 ? 1 : got / of);
const percent = (t: Tally): string => (t.of === 0 ? "-" : `${(share(t) * 100).toFixed(1)}%`);
const shown = (t: Tally): string => `${percent(t)} (${t.got}/${t.of})`;

/** Every score that fell below the baseline, and every document only one side has. */
export function regressions(results: Results, baseline: Results): string[] {
  const out: string[] = [];
  for (const [id, before] of Object.entries(baseline)) {
    const now = results[id];
    if (!now) {
      out.push(`${id}: no scores; the baseline has them`);
      continue;
    }
    for (const name of scoreNames) {
      if (share(now.scores[name]) < share(before.scores[name]) - tolerance)
        out.push(
          `${id}: ${name} fell from ${shown(before.scores[name])} to ${shown(now.scores[name])}`,
        );
    }
  }
  for (const id of Object.keys(results))
    if (!baseline[id]) out.push(`${id}: not in the baseline; run with --update`);
  return out;
}

const total = (list: Tally[]): Tally =>
  list.reduce((a, b) => ({ got: a.got + b.got, of: a.of + b.of }), { got: 0, of: 0 });

/** The results as Markdown: each format, each document, then every miss. */
export function report(results: Results): string {
  const entries = Object.entries(results).sort(([a], [b]) => (a < b ? -1 : 1));
  const of = (format: Format) => entries.filter(([, r]) => r.format === format);
  const table = (rows: string[][]) => {
    const widths = (rows[0] ?? []).map((_, x) => Math.max(...rows.map((r) => r[x]?.length ?? 0)));
    const lines = rows.map((r) => `| ${r.map((c, x) => c.padEnd(widths[x] ?? 0)).join(" | ")} |`);
    return lines.toSpliced(1, 0, `| ${widths.map((w) => "-".repeat(w)).join(" | ")} |`).join("\n");
  };
  const present = formats.filter((f) => of(f).length > 0);
  const byFormat = table([
    ["Format", "Documents", "Passages", "Values", ...scoreNames],
    ...present.map((f) => {
      const sum = (name: (typeof scoreNames)[number]) =>
        total(of(f).map(([, r]) => r.scores[name]));
      return [
        f,
        String(of(f).length),
        String(sum("order").of),
        String(sum("values").of),
        ...scoreNames.map((n) => shown(sum(n))),
      ];
    }),
  ]);
  const byDocument = table([
    ["Document", "Format", "Converter", ...scoreNames],
    ...present.flatMap((f) =>
      of(f).map(([id, r]) => [id, f, r.converter, ...scoreNames.map((n) => shown(r.scores[n]))]),
    ),
  ]);
  const gaps = present
    .flatMap((f) => of(f))
    .filter(([, r]) => r.misses.length > 0)
    .map(([id, r]) => `### ${id}\n\n${r.misses.map((m) => `- \`${m}\``).join("\n")}`);
  return [
    "# Fidelity on real-world documents",
    "Written by `pnpm fidelity --update` from `baseline.json`; do not edit. [README.md](README.md) says what each score means and what the set does not cover. These documents were not written for GroveConvert; the scores for the ones that were are in `benchmark/baseline.json`.",
    "## By format",
    byFormat,
    "## By document",
    byDocument,
    "## Known gaps",
    gaps.length > 0 ? gaps.join("\n\n") : "None.",
  ]
    .join("\n\n")
    .concat("\n");
}

/** The baseline as JSON, laid out as Biome does: a list of one short miss stays on its line. */
const toJson = (results: Results): string =>
  `${JSON.stringify(results, null, 2).replace(
    /^( *"misses": \[)\n *(.*)\n *(\],?)$/gm,
    (all, open, miss, close) =>
      `${open}${miss}${close}`.length <= 100 ? `${open}${miss}${close}` : all,
  )}\n`;

export async function readBaseline(): Promise<Results> {
  return JSON.parse(await readFile(baselineFile, "utf8")) as Results;
}

/** Downloads, converts and scores one document; throws with the reason when it cannot. */
async function measure(reference: Reference, entry: ManifestEntry, cache: string): Promise<Result> {
  const bytes = await fetchEntry(entry, cache);
  const outcome = await runConvert(entry, bytes, entry.timeoutMs ?? defaultLimits.timeoutMs);
  if (!outcome.ok) throw outcome.error;
  const doc = outcome.document as CanonicalDocument;
  return {
    format: reference.format,
    converter: doc.producer.converter.replace(/@.*$/, ""),
    ...score(doc, reference),
  };
}

async function main(argv: string[]): Promise<number> {
  const only: string[] = [];
  let update = false;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--update") update = true;
    else if (argv[i] === "--json") json = true;
    else if (argv[i] === "--only" && argv[i + 1]) only.push(argv[++i] as string);
    else throw new Error(`unknown or incomplete argument ${argv[i]}`);
  }
  if (update && only.length > 0) throw new Error("--update needs a run of every document");
  const manifest = JSON.parse(
    await readFile(new URL("../corpus/manifest.json", import.meta.url), "utf8"),
  ) as Manifest;
  const problems = validateManifest(manifest);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const entries = new Map(manifest.files.map((f) => [f.id, f]));
  const references = await readReferences();
  const unknown = only.filter((id) => !references.some((r) => r.id === id));
  if (unknown.length > 0) throw new Error(`no reference for ${unknown.join(", ")}`);
  const todo = references.filter((r) => only.length === 0 || only.includes(r.id));

  const cache = cacheDir();
  if (insideRepository(cache, fileURLToPath(new URL("..", import.meta.url))))
    throw new Error(`cache directory ${cache} lies inside the repository`);
  await mkdir(cache, { recursive: true });

  const results: Results = {};
  const failed: string[] = [];
  let next = 0;
  const worker = async () => {
    for (let r = todo[next++]; r; r = todo[next++]) {
      const entry = entries.get(r.id);
      try {
        if (!entry) throw new Error("not in corpus/manifest.json");
        results[r.id] = await measure(r, entry, cache);
      } catch (e) {
        failed.push(`${r.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 3 }, worker));

  const sorted = Object.fromEntries(
    todo.flatMap(({ id }) => (results[id] ? [[id, results[id]]] : [])),
  );
  console.log(json ? JSON.stringify(sorted, null, 2) : report(sorted));
  for (const line of failed) console.error(line);
  if (update) {
    if (failed.length > 0) return 1;
    await writeFile(baselineFile, toJson(sorted));
    await writeFile(resultsFile, report(sorted));
    return 0;
  }
  const baseline = Object.fromEntries(
    Object.entries(await readBaseline()).filter(([id]) => only.length === 0 || only.includes(id)),
  );
  const worse = regressions(sorted, baseline);
  for (const line of worse) console.error(line);
  return worse.length + failed.length > 0 ? 1 : 0;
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
