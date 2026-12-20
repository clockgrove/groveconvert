import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const trap = fileURLToPath(new URL("./support/no-network.ts", import.meta.url));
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
        "--allow-addons",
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
  if (dir === "hostile" || dir === "liteparse") continue;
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

const defaults = `
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
const [indexUrl, root] = process.argv.slice(2);
const { convert, estimate } = await import(indexUrl);
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc(body), body.length + 4);
  return out;
};
const header = Buffer.alloc(13);
header.writeUInt32BE(8, 0);
header.writeUInt32BE(8, 4);
header[8] = 8;
header[9] = 0;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", header),
  chunk("IDAT", deflateSync(Buffer.alloc(8 * 9, 255))),
  chunk("IEND", Buffer.alloc(0)),
]);
const pdf = readFileSync(root + "pdf/scanned.pdf");
const outcomes = [];
for (const [bytes, name] of [[png, "blank.png"], [pdf, "scanned.pdf"]]) {
  try {
    await estimate(bytes, { name });
    await convert(bytes, { name });
    outcomes.push("converted");
  } catch (e) {
    outcomes.push(e?.code);
  }
}
const attempts = globalThis.__networkAttempts ?? [];
console.log(JSON.stringify({ outcomes, attempts }));
process.exit(attempts.length === 0 ? 0 : 1);
`;

test("converting an image and a scanned PDF with default options opens no connection", () => {
  const r = runChild(defaults);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /NETWORK_ATTEMPT/);
  const { outcomes } = JSON.parse(r.stdout.trim().split("\n").pop() as string) as {
    outcomes: Array<string | undefined>;
  };
  for (const o of outcomes) assert.ok(o === "converted" || o === "unavailable", String(o));
});
