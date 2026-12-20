import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { ConvertError, available, convert, defaultLimits } from "../src/index.ts";
import {
  checkOutcome,
  coverageProblems,
  type Manifest,
  type ManifestEntry,
  type Outcome,
  validateManifest,
} from "./check.ts";

const downloadTimeoutMs = 120000;
const watchdogGraceMs = 15000;

interface Options {
  timeout?: number;
  only: string[];
  manifest: string;
}

/** Parses `--timeout <ms>`, `--only <id>` (repeatable) and `--manifest <path>`. */
export function parseArgs(argv: string[]): Options {
  const options: Options = {
    only: [],
    manifest: fileURLToPath(new URL("manifest.json", import.meta.url)),
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (value === undefined || !["--timeout", "--only", "--manifest"].includes(flag ?? "")) {
      throw new Error(`unknown or incomplete argument ${String(flag)}`);
    }
    i++;
    if (flag === "--only") options.only.push(value);
    else if (flag === "--manifest") options.manifest = resolve(value);
    else {
      const ms = Number(value);
      if (!Number.isInteger(ms) || ms <= 0) throw new Error(`--timeout must be a positive integer`);
      options.timeout = ms;
    }
  }
  return options;
}

/** The cache directory: the environment override, the XDG cache, or `~/.cache`. */
export function cacheDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.GROVECONVERT_CORPUS_CACHE) return resolve(env.GROVECONVERT_CORPUS_CACHE);
  const base = env.XDG_CACHE_HOME ? env.XDG_CACHE_HOME : join(homedir(), ".cache");
  return resolve(base, "groveconvert", "corpus");
}

/** Whether `dir` is the repository root or lies inside it. */
export function insideRepository(dir: string, root: string): boolean {
  const rel = relative(root, dir);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Why bytes miss the entry's pinned hash or size, `undefined` when they match. */
export function verifyBytes(entry: ManifestEntry, bytes: Uint8Array): string | undefined {
  const got = sha256(bytes);
  if (got !== entry.sha256) return `sha256 mismatch: got ${got}`;
  if (bytes.length !== entry.size) return `size mismatch: got ${bytes.length}`;
  return undefined;
}

async function readCached(path: string, entry: ManifestEntry): Promise<Uint8Array | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = await readFile(path);
  } catch {
    return undefined;
  }
  if (verifyBytes(entry, bytes) === undefined) return bytes;
  await rm(path, { force: true });
  return undefined;
}

/** The verified bytes of an entry, from the cache or downloaded into it; throws with the reason. */
export async function fetchEntry(entry: ManifestEntry, cache: string): Promise<Uint8Array> {
  const path = join(cache, entry.sha256);
  const cached = await readCached(path, entry);
  if (cached) return cached;
  let bytes: Uint8Array;
  try {
    const response = await fetch(entry.url, {
      redirect: "follow",
      signal: AbortSignal.timeout(downloadTimeoutMs),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (e) {
    throw new Error(`download failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const problem = verifyBytes(entry, bytes);
  if (problem) throw new Error(problem);
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, bytes);
  await rename(temp, path);
  return bytes;
}

/** Converts bytes under a time limit, with a watchdog that reports a hang as a timeout refusal. */
export async function runConvert(
  entry: ManifestEntry,
  bytes: Uint8Array,
  timeoutMs: number,
): Promise<Outcome> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  let timer: NodeJS.Timeout | undefined;
  const watchdog = new Promise<Outcome>((done) => {
    timer = setTimeout(() => {
      const error = new ConvertError("input_refused", `no result after ${timeoutMs} ms`, {
        limit: "timeoutMs",
      });
      done({ ok: false, error, elapsedMs: elapsed() });
    }, timeoutMs + watchdogGraceMs);
  });
  const work: Promise<Outcome> = convert(bytes, { name: entry.name, limits: { timeoutMs } }).then(
    (document) => ({ ok: true, document, elapsedMs: elapsed() }),
    (error: unknown) => ({ ok: false, error, elapsedMs: elapsed() }),
  );
  try {
    return await Promise.race([work, watchdog]);
  } finally {
    clearTimeout(timer);
  }
}

/** Checks one entry end to end; the reasons it misses, `[]` when it meets its expectation. */
export async function runEntry(
  entry: ManifestEntry,
  cache: string,
  defaultTimeout: number,
  peer = false,
): Promise<{ reasons: string[]; elapsedMs: number }> {
  const timeoutMs = entry.timeoutMs ?? defaultTimeout;
  let bytes: Uint8Array;
  try {
    bytes = await fetchEntry(entry, cache);
  } catch (e) {
    return { reasons: [e instanceof Error ? e.message : String(e)], elapsedMs: 0 };
  }
  if (entry.truncateTo !== undefined) bytes = bytes.subarray(0, entry.truncateTo);
  const outcome = await runConvert(entry, bytes, timeoutMs);
  return {
    reasons: checkOutcome(entry, outcome, timeoutMs, peer),
    elapsedMs: outcome.elapsedMs,
  };
}

/** Whether either LiteParse peer can run here, which decides the expectation of an entry with `expectWithPeer`. */
export async function liteparseInstalled(): Promise<boolean> {
  const { converters } = await available();
  return converters.includes("liteparse") || converters.includes("liteparse-wasm");
}

async function main(argv: string[]): Promise<number> {
  const options = parseArgs(argv);
  const manifest: unknown = JSON.parse(await readFile(options.manifest, "utf8"));
  const problems = validateManifest(manifest);
  if (problems.length > 0) {
    for (const p of problems) console.error(`manifest: ${p}`);
    return 2;
  }
  const { files } = manifest as Manifest;
  const cache = cacheDir();
  const root = fileURLToPath(new URL("..", import.meta.url));
  if (insideRepository(cache, resolve(root))) {
    console.error(
      `cache directory ${cache} lies inside the repository; set GROVECONVERT_CORPUS_CACHE`,
    );
    return 2;
  }
  await mkdir(cache, { recursive: true });

  const missed: string[] = [];
  if (options.only.length === 0) {
    for (const p of coverageProblems(manifest as Manifest)) {
      console.log(`FAIL coverage: ${p}`);
      missed.push(`coverage: ${p}`);
    }
  }
  const unknown = options.only.filter((id) => !files.some((f) => f.id === id));
  if (unknown.length > 0) {
    console.error(`no such id: ${unknown.join(", ")}`);
    return 2;
  }
  const selected =
    options.only.length > 0 ? files.filter((f) => options.only.includes(f.id)) : files;
  const peer = await liteparseInstalled();
  console.log(
    peer
      ? "LiteParse peer installed: entries with expectWithPeer must convert"
      : "no LiteParse peer installed: entries with expectWithPeer must meet expect",
  );
  for (const entry of selected) {
    const { reasons, elapsedMs } = await runEntry(
      entry,
      cache,
      options.timeout ?? defaultLimits.timeoutMs,
      peer,
    );
    if (reasons.length === 0) console.log(`ok   ${entry.id} (${elapsedMs} ms)`);
    for (const reason of reasons) {
      console.log(`FAIL ${entry.id}: ${reason}`);
      missed.push(`${entry.id} (${entry.name}): ${reason}`);
    }
  }
  console.log(`${selected.length} files, ${missed.length} missed`);
  if (missed.length > 0) {
    console.log("Missed:");
    for (const line of missed) console.log(`  ${line}`);
  }
  return missed.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(2);
    },
  );
}
