import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cacheKey, directoryCache, memoryCache, optionsHash } from "../src/cache.ts";
import type { Converter } from "../src/converter.ts";
import { type DocumentWithAssets, convert } from "../src/convert.ts";
import { ConvertError } from "../src/errors.ts";

const csv = new TextEncoder().encode("a,b\n1,2\n");

function fake(over: Partial<Converter> = {}): Converter & { calls: number } {
  const c = {
    id: "fake",
    revision: "1",
    accepts: ["text/csv"],
    leavesMachine: true,
    paid: true,
    deterministic: false,
    calls: 0,
    available: async () => true,
    estimate: async () => ({ mediaType: "text/csv", bytes: 0, pages: 1, pagesExact: false }),
    convert: async () => {
      c.calls++;
      return {
        tree: { type: "root" as const, children: [] },
        anchors: [],
        warnings: [],
        assets: [],
      };
    },
    ...over,
  };
  return c;
}

const run = (c: Converter, extra: object = {}) =>
  convert(csv, { name: "x.csv", converters: [c], converter: c.id, ...extra });

test("a second conversion with the same cache does not call the converter", async () => {
  const c = fake();
  const cache = memoryCache();
  const first = await run(c, { cache });
  const second = await run(c, { cache });
  assert.equal(c.calls, 1);
  assert.deepEqual(second, first);
});

test("force runs the converter again and replaces the entry", async () => {
  const c = fake();
  const cache = memoryCache();
  await run(c, { cache });
  await run(c, { cache, force: true });
  assert.equal(c.calls, 2);
  await run(c, { cache });
  assert.equal(c.calls, 2);
});

test("different converter options or revision miss", async () => {
  const cache = memoryCache();
  const a = fake({ options: { model: "a" } });
  const b = fake({ options: { model: "b" } });
  await run(a, { cache });
  await run(b, { cache });
  assert.equal(b.calls, 1);
  const r2 = fake({ revision: "2", options: { model: "a" } });
  await run(r2, { cache });
  assert.equal(r2.calls, 1);
  await run(a, { cache, hints: { language: "fr" } });
  assert.equal(a.calls, 2);
});

test("a cached result is not served under different limits", async () => {
  const c = fake();
  const cache = memoryCache();
  await run(c, { cache });
  await run(c, { cache, limits: { maxPages: 1 } });
  assert.equal(c.calls, 2);
  await run(c, { cache, limits: { maxPages: 1 } });
  assert.equal(c.calls, 2);
});

test("a longer timeout does not pay for the same result again", async () => {
  const c = fake();
  const cache = memoryCache();
  await run(c, { cache });
  await run(c, { cache, limits: { timeoutMs: 120_000, maxMemoryMb: 2048 } });
  assert.equal(c.calls, 1);
});

test("deterministic converters are never cached", async () => {
  const c = fake({ deterministic: true, leavesMachine: false });
  const cache = memoryCache();
  await run(c, { cache });
  await run(c, { cache });
  assert.equal(c.calls, 2);
});

test("producer records the converter and whether it leaves the machine", async () => {
  const hosted = await run(fake(), { cache: memoryCache() });
  assert.equal(hosted.producer.leavesMachine, true);
  assert.equal(hosted.producer.converter, "fake@1");
  const local = await convert(csv, { name: "x.csv" });
  assert.equal(local.producer.leavesMachine, false);
});

test("producer records the retention of a hosted converter and none for a local one", async () => {
  const hosted = await run(fake({ retention: "provider-terms" }), { cache: memoryCache() });
  assert.equal(hosted.producer.retention, "provider-terms");
  const zero = await run(fake({ retention: "zero" }), { cache: memoryCache() });
  assert.equal(zero.producer.retention, "zero");
  const undeclared = await run(fake(), { cache: memoryCache() });
  assert.equal(undeclared.producer.leavesMachine, true);
  assert.equal(undeclared.producer.retention, "provider-terms");
  const local = await convert(csv, { name: "x.csv" });
  assert.equal("retention" in local.producer, false);
});

test("convertAssets results are cached with their assets", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const sha = (await import("node:crypto")).createHash("sha256").update(bytes).digest("hex");
  const c = fake({
    convert: async () => {
      (c as unknown as { calls: number }).calls++;
      return {
        tree: { type: "root" as const, children: [] },
        anchors: [],
        warnings: [],
        assets: [{ id: "a1", name: "a.bin", mediaType: "application/octet-stream", sha256: sha }],
        assetBytes: new Map([[sha, bytes]]),
      };
    },
  });
  const cache = memoryCache();
  const withAssets = (): Promise<DocumentWithAssets> =>
    convert(csv, { name: "x.csv", converters: [c], converter: c.id, cache, assets: true });
  const first = await withAssets();
  const second = await withAssets();
  assert.equal((c as unknown as { calls: number }).calls, 1);
  assert.deepEqual([...(second.assets.get(sha) ?? [])], [1, 2, 3]);
  assert.equal(first.assets.size, 1);
});

test("a converter that throws credential_missing surfaces that code", async () => {
  const c = fake({
    convert: async () => {
      throw new ConvertError("credential_missing", "needs a key", { keyEnv: "K" });
    },
  });
  await assert.rejects(run(c, { cache: memoryCache() }), (e: ConvertError) => {
    assert.equal(e.code, "credential_missing");
    assert.equal(e.details.keyEnv, "K");
    return true;
  });
});

test("memoryCache evicts the oldest entry and returns copies", async () => {
  const cache = memoryCache(2);
  const doc = (m: string) => ({ document: { markdown: m } as never });
  await cache.set("a", doc("a"));
  await cache.set("b", doc("b"));
  await cache.set("c", doc("c"));
  assert.equal(await cache.get("a"), undefined);
  const hit = await cache.get("b");
  (hit?.document as { markdown: string }).markdown = "changed";
  assert.equal((await cache.get("b"))?.document.markdown, "b");
});

test("directoryCache round-trips a document with assets across instances", async () => {
  const dir = join(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "gc-cache-")), "nested");
  const doc = (await run(fake(), { cache: memoryCache() })) as never;
  await directoryCache(dir).set("k", {
    document: doc,
    assets: new Map([["h", new Uint8Array([9, 8])]]),
  });
  const hit = await directoryCache(dir).get("k");
  assert.deepEqual(hit?.document, doc);
  assert.deepEqual([...(hit?.assets?.get("h") ?? [])], [9, 8]);
  assert.equal(await directoryCache(dir).get("missing"), undefined);
});

test("a corrupt cache file is a miss", async () => {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "gc-cache-"));
  (await import("node:fs")).writeFileSync(join(dir, "bad.json"), "{nope");
  assert.equal(await directoryCache(dir).get("bad"), undefined);
});

test("keys depend on every part and options hash ignores key order", () => {
  const parts = { source: "s", converter: "c", revision: "1", options: "o" };
  const key = cacheKey(parts);
  for (const k of Object.keys(parts) as (keyof typeof parts)[]) {
    assert.notEqual(cacheKey({ ...parts, [k]: "other" }), key);
  }
  assert.equal(optionsHash({ a: 1, b: { c: 2, d: 3 } }), optionsHash({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(optionsHash({ a: 1 }), optionsHash({ a: 2 }));
});
