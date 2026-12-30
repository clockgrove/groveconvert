import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
export const fixtures = fileURLToPath(new URL("../fixtures/", import.meta.url));
export const run = (args: string[], input = "") => {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd: fixtures, encoding: "utf8", input });
  return { status: r.status, out: r.stdout, err: r.stderr };
};
