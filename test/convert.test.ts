import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { test } from "node:test";
import { zipSync } from "fflate";
import { ConvertError, canonicalDocumentSchema, convert, estimate } from "../src/index.ts";
import type { ConversionCache, Converter, ConverterInput } from "../src/index.ts";
import { buildCfb } from "./support/cfb.ts";
import { validate } from "./support/json-schema.ts";

const fixture = (p: string) => new URL(`./fixtures/${p}`, import.meta.url);

async function refused(p: Promise<unknown>): Promise<ConvertError> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof ConvertError, String(e));
    return e;
  }
  throw new assert.AssertionError({ message: "expected a ConvertError" });
}

const hang = (over: Partial<Converter> = {}): Converter => ({
  id: "hang",
  revision: "1",
  accepts: ["text/csv"],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  available: async () => true,
  estimate: async () => ({ mediaType: "text/csv", bytes: 0, pages: 1, pagesExact: false }),
  convert: () => new Promise(() => {}),
  ...over,
});

test("a caller's own converter receives the ocr options exactly as given, and none otherwise", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const spy = hang({
    id: "spy",
    convert: async (input) => {
      seen.push(input as unknown as Record<string, unknown>);
      return { tree: { type: "root", children: [] }, anchors: [], warnings: [], assets: [] };
    },
  });
  const csv = () => new TextEncoder().encode("a,b\n1,2\n");
  const ocr = { tessdataPath: "/data/tess", language: "eng+deu" };
  await convert(csv(), { name: "x.csv", ocr, converters: [spy], converter: "spy" });
  await convert(csv(), { name: "x.csv", converters: [spy], converter: "spy" });
  assert.deepEqual(seen[0]?.ocr, ocr);
  assert.equal("ocr" in (seen[1] ?? {}), false);
});

test("every input shape converts to a schema-valid document", async () => {
  const file = new Uint8Array(await readFile(fixture("csv/regions.csv")));
  const web = () =>
    new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(file.subarray(0, 10));
        c.enqueue(file.subarray(10));
        c.close();
      },
    });
  const inputs = [
    file,
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
    web(),
    Readable.from([file.subarray(0, 7), file.subarray(7)]),
  ];
  let markdown: string | undefined;
  for (const input of inputs) {
    const doc = await convert(input as never, { name: "regions.csv" });
    assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
    assert.equal(doc.metadata.mediaType, "text/csv");
    assert.match(doc.producer.converter, /^csv@/);
    markdown ??= doc.markdown;
    assert.equal(doc.markdown, markdown);
  }
  assert.equal(file.byteLength > 0, true);
});

test("the caller's bytes are not detached", async () => {
  const bytes = new Uint8Array(await readFile(fixture("csv/regions.csv")));
  await convert(bytes, { name: "regions.csv" });
  assert.ok(bytes.byteLength > 0);
});

test("a hint decides a text format without an extension", async () => {
  const text = new TextEncoder().encode("# Title\n\nSome text.\n");
  const doc = await convert(text, { hints: { mediaType: "text/markdown" } });
  assert.equal(doc.metadata.mediaType, "text/markdown");
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("an endless stream is refused at maxBytes and no longer read", async () => {
  let produced = 0;
  let closed = false;
  async function* endless() {
    try {
      for (;;) {
        produced++;
        yield new Uint8Array(1000);
      }
    } finally {
      closed = true;
    }
  }
  const err = await refused(convert(endless(), { limits: { maxBytes: 5000 } }));
  assert.equal(err.code, "input_refused");
  assert.equal(err.details.limit, "maxBytes");
  assert.equal(produced, 6);
  assert.equal(closed, true);
});

test("a web stream is cancelled when it passes maxBytes", async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      c.enqueue(new Uint8Array(1000));
    },
    cancel() {
      cancelled = true;
    },
  });
  const err = await refused(convert(stream, { limits: { maxBytes: 3000 } }));
  assert.equal(err.details.limit, "maxBytes");
  assert.equal(cancelled, true);
});

test("a producer may fill the same buffer again for each chunk", async () => {
  const words = ["Alpha ", "Bravo ", "Delta "];
  async function* reused() {
    // A view into the middle of a larger allocation, as Node's buffers are.
    const chunk = Buffer.from(new ArrayBuffer(64), 16, 6);
    for (const word of words) {
      chunk.write(word);
      yield chunk;
    }
  }
  const whole = await convert(Buffer.from(words.join("")), { name: "a.txt" });
  assert.deepEqual(await convert(reused(), { name: "a.txt" }), whole);
  const text = Readable.from(["Alpha"]) as AsyncIterable<never>;
  await assert.rejects(convert(text, { name: "a.txt" }), TypeError);
});

test("a stream that stalls ends the call at once on abort and at timeoutMs, and is told to stop", async () => {
  const first = new TextEncoder().encode("a,b\n");
  const never = new Promise<never>(() => {});
  for (const how of ["abort", "timeout"]) {
    const ended: string[] = [];
    let late: (() => void) | undefined;
    const web = new ReadableStream<Uint8Array>({
      start: (c) => c.enqueue(first),
      cancel: () => {
        ended.push("web");
        return never;
      },
    });
    let given = 0;
    const iterable: AsyncIterable<Uint8Array> = {
      [Symbol.asyncIterator]: () => ({
        next: () =>
          given++ === 0
            ? Promise.resolve({ done: false, value: first })
            : new Promise((r) => {
                late = () => r({ done: false, value: first });
              }),
        return: () => {
          ended.push("iterable");
          return never;
        },
      }),
    };
    const node = new Readable({ read() {} });
    node.push(first);
    for (const input of [web, iterable, node]) {
      let started = false;
      const own = { ...hang(), convert: () => ((started = true), never) };
      const reason = new Error("no longer needed");
      const stop = new AbortController();
      if (how === "abort") setTimeout(() => stop.abort(reason), 30);
      const from = performance.now();
      const e = await convert(input, {
        name: "x.csv",
        converters: [own],
        converter: "hang",
        signal: stop.signal,
        limits: { timeoutMs: how === "abort" ? 20_000 : 60 },
      }).catch((e: unknown) => e);
      assert.ok(performance.now() - from < 5000);
      if (how === "abort") assert.equal(e, reason);
      else {
        assert.equal((e as ConvertError).code, "input_refused");
        assert.equal((e as ConvertError).details.limit, "timeoutMs");
      }
      late?.();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(started, false);
    }
    assert.deepEqual(ended, ["web", "iterable"]);
    assert.equal(web.locked, false);
    assert.equal(node.destroyed, true);
  }
});

test("reading the input and converting it share one time limit", async () => {
  async function* slow() {
    await new Promise((r) => setTimeout(r, 1000));
    yield new TextEncoder().encode("a,b\n1,2\n");
  }
  const from = performance.now();
  const err = await refused(
    convert(slow(), {
      name: "x.csv",
      converters: [hang()],
      converter: "hang",
      limits: { timeoutMs: 1500 },
    }),
  );
  assert.equal(err.details.limit, "timeoutMs");
  const ms = performance.now() - from;
  assert.ok(ms < 2400, `${ms} ms`);
});

test("the time limit covers a cache that hangs, and no conversion starts after it", async () => {
  const csv = new TextEncoder().encode("a,b\n1,2\n");
  const never = new Promise<never>(() => {});
  let started = 0;
  const own = hang({
    convert: () => {
      started++;
      return never;
    },
  });
  const call = (converter: Converter, cache?: ConversionCache) =>
    refused(
      convert(csv, {
        name: "x.csv",
        converters: [converter],
        converter: "hang",
        limits: { timeoutMs: 60 },
        ...(cache ? { cache } : {}),
      }),
    );
  const cache = { get: () => never, set: () => never };
  assert.equal((await call({ ...own, deterministic: false }, cache)).details.limit, "timeoutMs");
  const slow = async (input: ConverterInput) => {
    await new Promise((r) => setTimeout(r, 120));
    return own.estimate(input);
  };
  assert.equal((await call({ ...own, estimate: slow })).details.limit, "timeoutMs");
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(started, 0);
});

test("a legacy DOC with no document inside is convert_failed", async () => {
  const cfb = buildCfb([{ name: "WordDocument", data: new Uint8Array(16) }]);
  const err = await refused(convert(cfb));
  assert.equal(err.code, "convert_failed");
});

test("a converter that never resolves is cut off at timeoutMs in the calling thread", async () => {
  const started = Date.now();
  const err = await refused(
    convert(new TextEncoder().encode("a,b\n1,2\n"), {
      name: "x.csv",
      converters: [hang()],
      converter: "hang",
      limits: { timeoutMs: 100 },
    }),
  );
  assert.equal(err.code, "input_refused");
  assert.equal(err.details.limit, "timeoutMs");
  assert.ok(Date.now() - started < 3000);
});

test("the worker is killed at timeoutMs", async () => {
  const bytes = new Uint8Array(await readFile(fixture("pdf/report.pdf")));
  const err = await refused(convert(bytes, { limits: { timeoutMs: 1 } }));
  assert.equal(err.code, "input_refused");
  assert.equal(err.details.limit, "timeoutMs");
});

test("the zip pre-scan refuses an inflating container before any converter runs", async () => {
  const bytes = zipSync({
    "[Content_Types].xml": new TextEncoder().encode("<Types/>"),
    "word/document.xml": new TextEncoder().encode("<w:document/>"),
    "word/padding.bin": new Uint8Array(2_000_000),
  });
  const err = await refused(convert(bytes, { limits: { maxInflatedBytes: 1_000_000 } }));
  assert.equal(err.code, "input_refused");
  assert.equal(err.details.limit, "maxInflatedBytes");
});

test("a hosted converter is used only when named", async () => {
  let calls = 0;
  const hosted = hang({
    id: "hosted",
    leavesMachine: true,
    accepts: ["application/pdf"],
    convert: async () => {
      calls++;
      return { tree: { type: "root", children: [] }, anchors: [], warnings: [], assets: [] };
    },
  });
  const pdf = new Uint8Array(await readFile(fixture("pdf/report.pdf")));
  const local = await convert(pdf, { converters: [hosted] });
  assert.match(local.producer.converter, /^(pdf|liteparse)/);
  assert.equal(calls, 0);
  const named = await convert(pdf, { converters: [hosted], converter: "hosted" });
  assert.equal(named.producer.converter, "hosted@1");
  assert.equal(calls, 1);
});

test("a converter that throws a plain error becomes convert_failed", async () => {
  const bad = hang({
    id: "bad",
    convert: async () => {
      throw new Error("boom");
    },
  });
  const err = await refused(
    convert(new TextEncoder().encode("a,b\n"), {
      name: "x.csv",
      converters: [bad],
      converter: "bad",
    }),
  );
  assert.equal(err.code, "convert_failed");
  assert.equal(err.details.converter, "bad");
});

test("estimate reports pages and bytes without converting", async () => {
  const path = fixture("pdf/report.pdf");
  const bytes = new Uint8Array(await readFile(path));
  assert.deepEqual(await estimate(bytes, { converter: "pdf" }), {
    mediaType: "application/pdf",
    bytes: (await stat(path)).size,
    pages: 2,
    pagesExact: true,
  });
  const pptx = new Uint8Array(await readFile(fixture("office/update.pptx")));
  const e = await estimate(pptx);
  assert.equal(
    e.mediaType,
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  );
  assert.equal(e.bytes, pptx.byteLength);
  const doc = await convert(pptx);
  assert.equal(e.pages, doc.anchors.filter((a) => "slide" in a).length);
});

test("an input with more counted pages than maxPages is refused before converting", async () => {
  const pdf = new Uint8Array(await readFile(fixture("pdf/report.pdf")));
  const err = await refused(convert(pdf, { limits: { maxPages: 1 } }));
  assert.equal(err.code, "input_refused");
  assert.equal(err.details.limit, "maxPages");
  const doc = await convert(pdf, { limits: { maxPages: 2 } });
  assert.equal(doc.metadata.pageCount, 2);
});

test("hints.language fills metadata.language when the file names none", async () => {
  const csv = new TextEncoder().encode("a,b\n1,2\n");
  const doc = await convert(csv, { name: "x.csv", hints: { language: "de" } });
  assert.equal(doc.metadata.language, "de");
  const html = new TextEncoder().encode('<html lang="fr"><body><p>x</p></body></html>');
  const named = await convert(html, { name: "x.html", hints: { language: "de" } });
  assert.equal(named.metadata.language, "fr");
});

test("signal cancels a call in the worker, in the calling thread, and before it starts", async () => {
  const reason = new Error("no longer needed");
  const scan = await readFile(fixture("pdf/scanned.pdf"));
  const stop = new AbortController();
  setTimeout(() => stop.abort(reason), 50);
  await assert.rejects(convert(scan, { signal: stop.signal }), reason);
  await assert.rejects(convert(scan, { signal: stop.signal }), reason);
  const own = new AbortController();
  setTimeout(() => own.abort(reason), 50);
  const csv = new TextEncoder().encode("a,b\n1,2\n");
  const options = { name: "x.csv", converters: [hang()], converter: "hang", signal: own.signal };
  await assert.rejects(convert(csv, options), reason);
});

test("a worker started ahead serves later calls and does not keep the process alive", () => {
  const index = new URL("../src/index.ts", import.meta.url).href;
  const script = `
    const { convert } = await import(${JSON.stringify(index)});
    const run = (i) => convert(new TextEncoder().encode("a,b\\n" + i + ",2\\n"), { name: "x.csv" });
    for (let i = 0; i < 4; i++) {
      const doc = await run(i);
      if (!doc.markdown.includes("| " + i + " |")) throw new Error(doc.markdown);
    }
    await Promise.all([run(5), run(6), run(7)]);
    console.log("done");`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    // Under the 10 seconds an unused worker is kept.
    timeout: 9000,
  });
  assert.equal(child.stderr, "");
  assert.equal(child.stdout, "done\n");
  assert.equal(child.status, 0);
});

test("a call keeps the options it was given, whatever the caller does to them next", async () => {
  const file = await readFile(fixture("pdf/report.pdf"));
  const options = { pages: "1", hints: { mediaType: "application/pdf" } };
  const first = convert(Readable.from([file]), options);
  options.pages = "2";
  options.hints.mediaType = "text/plain";
  const second = await convert(file, { pages: "2" });
  const { markdown } = await first;
  assert.notEqual(markdown, second.markdown);
  assert.equal(markdown, (await convert(file, { pages: "1" })).markdown);
});
