import assert from "node:assert/strict";
import { test } from "node:test";
import { imageOnlyPdf, renderedReportPng } from "./support/scan.ts";
import { lastLine, runChild } from "./support/network-child.ts";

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
    assert.equal(result.converter, "liteparse@8");
    assert.match(result.markdown, /Quarterly report/);
    assert.match(result.markdown, /Revenue grew/);
  }
});
