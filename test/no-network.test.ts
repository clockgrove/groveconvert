import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// `--import` takes a module specifier, so a file URL: a bare Windows path (D:\...) reads as scheme "d:".
const trap = new URL("./support/no-network.ts", import.meta.url).href;
const indexUrl = new URL("../src/index.ts", import.meta.url).href;
const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));

function runChild(script: string, workerScript = "") {
  const dir = mkdtempSync(join(tmpdir(), "no-network-"));
  try {
    const file = join(dir, "run.mjs");
    writeFileSync(file, script);
    writeFileSync(join(dir, "worker.mjs"), workerScript);
    return spawnSync(
      process.execPath,
      [
        "--import",
        trap,
        "--permission",
        "--allow-fs-read=*",
        "--allow-worker",
        file,
        indexUrl,
        fixtures,
      ],
      { encoding: "utf8", timeout: 120000 },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const convertAll = `
import { readdirSync, readFileSync } from "node:fs";
const [indexUrl, root] = process.argv.slice(2);
const { convert, estimate } = await import(indexUrl);
let converted = 0;
let failed = 0;
for (const dir of readdirSync(root)) {
  if (dir === "hostile") continue;
  for (const name of readdirSync(root + dir)) {
    if (name.endsWith(".ts")) continue;
    const bytes = readFileSync(root + dir + "/" + name);
    try {
      await estimate(bytes, { name });
      await convert(bytes, { name });
      converted++;
    } catch (e) {
      if (e?.code === "input_refused" && name === "encrypted.pdf") { converted++; continue; }
      failed++;
      console.error("FAILED", dir + "/" + name, e?.message);
    }
  }
}
const attempts = globalThis.__networkAttempts ?? [];
console.log(JSON.stringify({ converted, failed, attempts }));
process.exit(failed === 0 && attempts.length === 0 && converted > 20 ? 0 : 1);
`;

const control = `
import net from "node:net";
import { Worker } from "node:worker_threads";
try { await fetch("http://127.0.0.1:9"); } catch {}
try { net.connect(9, "127.0.0.1"); } catch {}
await new Promise((resolve) => {
  const w = new Worker(new URL("./worker.mjs", import.meta.url));
  w.on("exit", resolve);
});
console.log(JSON.stringify(globalThis.__networkAttempts));
`;

test("converting every fixture with the permission model and no network opens no connection", () => {
  const r = runChild(convertAll);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /NETWORK_ATTEMPT/);
});

test("control: the trap records attempts, in the main thread and in a worker", () => {
  const r = runChild(control, 'try { fetch("http://127.0.0.1:9"); } catch {}');
  assert.equal(r.status, 0, r.stderr);
  const attempts = JSON.parse(r.stdout.trim()) as Array<{ api: string }>;
  assert.deepEqual(
    attempts.map((a) => a.api),
    ["fetch", "net.connect"],
  );
  const lines = r.stderr.split("\n").filter((l) => l.startsWith("NETWORK_ATTEMPT"));
  assert.equal(lines.length, 3);
  assert.equal(lines.filter((l) => l === "NETWORK_ATTEMPT fetch").length, 2);
});
