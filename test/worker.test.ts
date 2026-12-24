import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { convert } from "../src/index.ts";

const index = new URL("../src/index.ts", import.meta.url).href;
const pdf = fileURLToPath(new URL("./fixtures/pdf/report.pdf", import.meta.url));

/** Runs code that converts in a process of its own, where every worker started is counted. */
function run(body: string, processors?: number): { lines: string[]; ms: number } {
  const code = `
    import { createRequire, syncBuiltinESMExports } from "node:module";
    const threads = createRequire(import.meta.url)("node:worker_threads");
    if (${processors ?? 0}) createRequire(import.meta.url)("node:os").availableParallelism = () => ${processors ?? 0};
    let started = 0;
    threads.Worker = class extends threads.Worker { constructor(...a) { super(...a); started++; } };
    syncBuiltinESMExports();
    const { convert } = await import(${JSON.stringify(index)});
    const { readFileSync } = await import("node:fs");
    const text = (s, name = "a.md", options = {}) => convert(new TextEncoder().encode(s), { name, ...options });
    ${body}`;
  const from = performance.now();
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(r.status, 0, r.stderr);
  return { lines: r.stdout.trim().split("\n"), ms: performance.now() - from };
}

test("small text files share workers, and the process exits by itself", () => {
  const { lines, ms } = run(`
    for (let i = 0; i < 40; i++) {
      const doc = await text("# Note " + i, i % 2 ? "a.md" : "a.txt");
      if (!doc.markdown.includes("Note " + i)) throw new Error(doc.markdown);
    }
    console.log(started);`);
  assert.ok(Number(lines[0]) <= 2, `${lines[0]} workers`);
  // Well under the 10 seconds that a worker waits.
  assert.ok(ms < 9000, `${ms} ms`);
});

test("small text files share workers on one processor, one by one and four at a time", () => {
  const { lines } = run(
    `
    let next = 0;
    const work = async () => { while (next < 40) await text("# Note " + next++); };
    await work();
    console.log(started);
    next = 0;
    await Promise.all([work(), work(), work(), work()]);
    console.log(started);`,
    1,
  );
  assert.ok(Number(lines[0]) <= 2, `${lines[0]} workers`);
  assert.ok(Number(lines[1]) <= 6, `${lines[1]} workers`);
});

test("calls at the same time each have a worker of their own, and get their own answer", async () => {
  const notes = Array.from({ length: 6 }, (_, i) => `Note ${i}`);
  for (let round = 0; round < 3; round++) {
    const docs = await Promise.all(
      notes.map((n) => convert(new TextEncoder().encode(n), { name: "a.txt" })),
    );
    assert.deepEqual(
      docs.map((d) => d.markdown.trim()),
      notes,
    );
  }
});

test("a worker is not used again after a PDF, a failure, a timeout or a cancelled call", () => {
  const { lines } = run(`
    const { readFileSync: read } = await import("node:fs");
    const count = async (what) => {
      await text("warm");
      await text("warm");
      const before = started;
      await what().then(() => {}, (e) => console.log(typeof e.code === "string" ? e.code : e.name));
      const doc = await text("# After");
      await text("# After");
      console.log(doc.markdown.trim(), started > before);
    };
    await count(() => convert(read(${JSON.stringify(pdf)}), { name: "a.pdf" }));
    await count(() => convert(new Uint8Array([1, 2, 3, 0, 255]), { name: "a.bin" }));
    await count(() => text("word ".repeat(200000), "a.md", { limits: { timeoutMs: 20 } }));
    await count(() => text("word ".repeat(200000), "a.md", { signal: AbortSignal.timeout(20) }));`);
  assert.deepEqual(lines, [
    "# After true",
    "unsupported_media",
    "# After true",
    "input_refused",
    "# After true",
    "TimeoutError",
    "# After true",
  ]);
});

test("a call with another memory limit does not get a worker with the old one", async () => {
  await convert(new TextEncoder().encode("a"), { name: "a.md" });
  const bytes = readFileSync(pdf);
  const doc = await convert(bytes, { name: "a.pdf", limits: { maxMemoryMb: 700 } });
  assert.ok(doc.markdown.length > 0);
});
