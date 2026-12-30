import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

const allTests = "test/**/*.test.ts";

/** Options of `node --test` that stand alone; any other `--test-…` without `=` takes the next word. */
const alone = new Set(["--test-force-exit", "--test-only", "--test-update-snapshots"]);

/** What `node --test` gets: options before files, as Node ignores them after, and unit tests by default. */
export function testArgs(args: string[]): string[] {
  const all = args[0] === "--all";
  if (all) args = args.slice(1);
  const options: string[] = [];
  const files: string[] = [];
  let value = false;
  for (const arg of args) {
    if (arg === "--") continue;
    if (value || arg.startsWith("-")) {
      options.push(arg);
      value = !value && /^--test-[^=]*$/.test(arg) && !alone.has(arg);
    } else files.push(arg);
  }
  if (!options.some((o) => /^--test-concurrency(=|$)/.test(o)))
    options.unshift("--test-concurrency=4");
  if (files.length) return [...options, ...files];
  if (all) return [...options, allTests];
  const units = globSync(allTests).filter((file) => !file.startsWith(`test${sep}long${sep}`));
  return [...options, ...units.sort()];
}

if (import.meta.main) {
  // The tests start many Node processes and workers that load the same modules, so they share the compiled code.
  const cache = mkdtempSync(join(tmpdir(), "groveconvert-test-"));
  try {
    const run = spawnSync(process.execPath, ["--test", ...testArgs(process.argv.slice(2))], {
      stdio: "inherit",
      env: { ...process.env, NODE_COMPILE_CACHE: cache },
    });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  } finally {
    rmSync(cache, { recursive: true, force: true, maxRetries: 3 });
  }
}
