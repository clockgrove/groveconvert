import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { imageOnlyPdf, renderedReportPng } from "./support/scan.ts";

// `--import` takes a module specifier, so a file URL: a bare Windows path (D:\...) reads as scheme "d:".
const trap = new URL("./support/no-network.ts", import.meta.url).href;
const indexUrl = new URL("../src/index.ts", import.meta.url).href;
const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  /** What reached the proxy sink: one entry per connection, then its first request line. */
  proxied: string[];
}

/**
 * Runs a script in a child with the JS-level trap preloaded and every proxy variable pointing at a local
 * sink that forwards nothing. Native code that makes its own HTTP requests (a peer's addon fetching OCR
 * data, say) goes through the proxy variables, so the sink records what the JS trap cannot see.
 */
async function runChild(
  script: string,
  workerScript = "",
  files: Record<string, Uint8Array> = {},
): Promise<Run> {
  const dir = mkdtempSync(join(tmpdir(), "no-network-"));
  const cache = join(dir, "cache");
  mkdirSync(cache);
  const proxied: string[] = [];
  const sink = createServer((socket) => {
    proxied.push("connection");
    socket.once("data", (d) => proxied.push(d.toString("latin1").split("\r\n")[0] ?? ""));
    socket.on("error", () => {});
    setTimeout(() => socket.destroy(), 100);
  });
  await new Promise<void>((resolve) => sink.listen(0, "127.0.0.1", resolve));
  const address = sink.address();
  const proxy = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  // The bundled English OCR data is unpacked once into the cache, the only place the child may write.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NO_PROXY: "",
    no_proxy: "",
    XDG_CACHE_HOME: cache,
  };
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) {
    env[name] = proxy;
    env[name.toLowerCase()] = proxy;
  }
  try {
    const file = join(dir, "run.mjs");
    writeFileSync(file, script);
    writeFileSync(join(dir, "worker.mjs"), workerScript);
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
    const child = spawn(
      process.execPath,
      [
        "--import",
        trap,
        "--permission",
        "--allow-fs-read=*",
        `--allow-fs-write=${cache}`,
        "--allow-worker",
        "--allow-addons",
        file,
        indexUrl,
        fixtures,
        dir,
      ],
      { env, timeout: 120000 },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      stdout += d;
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => {
      stderr += d;
    });
    const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
    return { status, stdout, stderr, proxied };
  } finally {
    await new Promise((resolve) => sink.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}

const lastLine = (r: Run) => JSON.parse(r.stdout.trim().split("\n").pop() as string);

const convertAll = `
import { readdirSync, readFileSync } from "node:fs";
const [indexUrl, root] = process.argv.slice(2);
const { convert, estimate } = await import(indexUrl);
let converted = 0;
let failed = 0;
for (const dir of readdirSync(root)) {
  if (dir === "hostile" || dir === "liteparse" || dir === "hosted" || dir === "speech") continue;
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

test("converting every fixture with the permission model and no network opens no connection", async () => {
  const r = await runChild(convertAll);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /NETWORK_ATTEMPT/);
  assert.deepEqual(r.proxied, []);
});

test("control: the trap records attempts, in the main thread and in a worker", async () => {
  const r = await runChild(control, 'try { fetch("http://127.0.0.1:9"); } catch {}');
  assert.equal(r.status, 0, r.stderr);
  const attempts = JSON.parse(r.stdout.trim()) as Array<{ api: string }>;
  assert.deepEqual(r.proxied, []);
  assert.deepEqual(
    attempts.map((a) => a.api),
    ["fetch", "net.connect"],
  );
  const lines = r.stderr.split("\n").filter((l) => l.startsWith("NETWORK_ATTEMPT"));
  assert.equal(lines.length, 3);
  assert.equal(lines.filter((l) => l === "NETWORK_ATTEMPT fetch").length, 2);
});

const defaults = `
import { readFileSync } from "node:fs";
const [indexUrl, , dir] = process.argv.slice(2);
const { convert, estimate } = await import(indexUrl);
const results = [];
for (const name of ["scan.pdf", "photo.png"]) {
  const bytes = readFileSync(dir + "/" + name);
  await estimate(bytes, { name });
  const doc = await convert(bytes, { name });
  results.push({ converter: doc.producer.converter, markdown: doc.markdown });
}
const attempts = globalThis.__networkAttempts ?? [];
console.log(JSON.stringify({ results, attempts }));
process.exit(attempts.length === 0 ? 0 : 1);
`;

test("a scanned PDF and a photo of printed text convert with default options and open no connection", {
  timeout: 180000,
}, async () => {
  const png = await renderedReportPng();
  const r = await runChild(defaults, "", { "scan.pdf": imageOnlyPdf(png), "photo.png": png });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /NETWORK_ATTEMPT/);
  assert.deepEqual(r.proxied, []);
  const { results, attempts } = lastLine(r) as {
    results: Array<{ converter: string; markdown: string }>;
    attempts: unknown[];
  };
  assert.deepEqual(attempts, []);
  assert.equal(results.length, 2);
  for (const result of results) {
    assert.equal(result.converter, "liteparse@5");
    assert.match(result.markdown, /Quarterly report/);
    assert.match(result.markdown, /Revenue grew/);
  }
});
