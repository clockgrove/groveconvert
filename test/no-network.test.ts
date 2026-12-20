import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { native, peerState, wasm } from "../src/peers.ts";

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
async function runChild(script: string, workerScript = ""): Promise<Run> {
  const dir = mkdtempSync(join(tmpdir(), "no-network-"));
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
  const env: NodeJS.ProcessEnv = { ...process.env, NO_PROXY: "", no_proxy: "" };
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) {
    env[name] = proxy;
    env[name.toLowerCase()] = proxy;
  }
  try {
    const file = join(dir, "run.mjs");
    writeFileSync(file, script);
    writeFileSync(join(dir, "worker.mjs"), workerScript);
    const child = spawn(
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

const skipNative = peerState(native).installed
  ? false
  : `${native.name}@${native.version} is not installed (${native.install})`;

const convertAll = `
import { readdirSync, readFileSync } from "node:fs";
const [indexUrl, root] = process.argv.slice(2);
const { convert, estimate } = await import(indexUrl);
let converted = 0;
let failed = 0;
for (const dir of readdirSync(root)) {
  if (dir === "hostile" || dir === "liteparse" || dir === "hosted") continue;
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
    outcomes.push((await convert(bytes, { name })).producer.converter);
  } catch (e) {
    outcomes.push(e?.code);
  }
}
const attempts = globalThis.__networkAttempts ?? [];
console.log(JSON.stringify({ outcomes, attempts }));
process.exit(attempts.length === 0 ? 0 : 1);
`;

test("converting an image and a scanned PDF with default options opens no connection", async () => {
  const r = await runChild(defaults);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /NETWORK_ATTEMPT/);
  assert.deepEqual(r.proxied, []);
  const { outcomes } = lastLine(r) as { outcomes: Array<string | undefined> };
  // With the native peer installed it handles both, with OCR possible but not allowed.
  const expected = peerState(native).installed
    ? ["liteparse@1", "liteparse@1"]
    : peerState(wasm).installed
      ? ["liteparse-wasm@1", "liteparse-wasm@1"]
      : ["unavailable", "pdf@1"];
  assert.deepEqual(outcomes, expected);
});

const download = `
import { readFileSync } from "node:fs";
const [indexUrl, root] = process.argv.slice(2);
const { convert } = await import(indexUrl);
const doc = await convert(readFileSync(root + "pdf/scanned.pdf"), {
  name: "scanned.pdf",
  ocr: { allowDownloads: ["tessdata"] },
});
console.log(JSON.stringify({ converter: doc.producer.converter }));
`;

test("control: the proxy sink sees the native peer's own download of OCR data, once the caller allows it", {
  skip: skipNative,
}, async () => {
  const r = await runChild(download);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.deepEqual(lastLine(r), { converter: "liteparse@1" });
  assert.doesNotMatch(r.stderr, /NETWORK_ATTEMPT/, "the addon bypasses the JS trap");
  assert.ok(r.proxied.includes("connection"), r.stderr);
  assert.ok(
    r.proxied.some((l) => /^CONNECT github\.com:443 /.test(l)),
    JSON.stringify(r.proxied),
  );
});
