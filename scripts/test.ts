import { spawnSync } from "node:child_process";

/** Options of `node --test` that stand alone; any other `--test-…` without `=` takes the next word. */
const alone = new Set(["--test-force-exit", "--test-only", "--test-update-snapshots"]);

/** What `node --test` gets: options before files, as Node ignores them after, and every test unless some are named. */
export function testArgs(args: string[]): string[] {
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
  return [...options, ...(files.length > 0 ? files : ["test/**/*.test.ts"])];
}

if (import.meta.main) {
  const run = spawnSync(process.execPath, ["--test", ...testArgs(process.argv.slice(2))], {
    stdio: "inherit",
  });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
}
