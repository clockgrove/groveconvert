import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { memoryCache } from "../../src/cache.ts";
import type { ConverterInput } from "../../src/converter.ts";
import { ConvertError } from "../../src/errors.ts";
import { convert } from "../../src/convert.ts";
import { mistralOcrConverter } from "../../src/converters/mistral.ts";
import { defaultLimits } from "../../src/limits.ts";
import { canonicalDocumentSchema } from "../../src/index.ts";
import { validate } from "../support/json-schema.ts";

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
const pdfBytes = new Uint8Array(fixture("pdf/report.pdf"));
const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const ocrPdf = fixture("hosted/mistral-ocr-pdf.json").toString();
const ocrImage = fixture("hosted/mistral-ocr-image.json").toString();

const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

const input = (over: Partial<ConverterInput> = {}): ConverterInput => ({
  bytes: pdfBytes,
  mediaType: "application/pdf",
  hints: {},
  limits: defaultLimits,
  depth: 0,
  ...over,
});

interface Seen {
  url: string;
  method: string;
  auth: string | null;
  body: Record<string, unknown>;
}

function stub(reply: () => Response) {
  const seen: Seen[] = [];
  const fetcher = (async (req: Request) => {
    seen.push({
      url: req.url,
      method: req.method,
      auth: req.headers.get("authorization"),
      body: JSON.parse(await req.text()),
    });
    return reply();
  }) as unknown as typeof fetch;
  return { seen, fetcher };
}

const ok = (body: string) => () =>
  new Response(body, { status: 200, headers: { "content-type": "application/json" } });

test("a PDF goes to /v1/ocr as a document_url and maps pages, tables and images", async () => {
  const env = "MISTRAL_TEST_KEY_PDF";
  process.env[env] = "sk-mistral-pdf-secret";
  const s = stub(ok(ocrPdf));
  const c = mistralOcrConverter({ retention: "provider-terms", keyEnv: env, fetch: s.fetcher });
  const result = await c.convert(input({ keepAssets: true }));
  assert.equal(s.seen.length, 1);
  const [req] = s.seen as [Seen];
  assert.equal(req.method, "POST");
  assert.ok(new URL(req.url).pathname.endsWith("/v1/ocr"));
  assert.equal(req.auth, "Bearer sk-mistral-pdf-secret");
  assert.equal(req.body.model, "mistral-ocr-latest");
  assert.equal(req.body.include_image_base64, true);
  const doc = req.body.document as { type: string; document_url: string };
  assert.equal(doc.type, "document_url");
  assert.ok(doc.document_url.startsWith("data:application/pdf;base64,"));

  assert.equal(result.metadata?.pageCount, 2);
  assert.deepEqual(
    result.anchors.filter((a) => !("bbox" in a)).map((a) => "page" in a && a.page),
    [1, 2],
  );
  const types = result.tree.children.map((n) => n.type);
  assert.deepEqual(types, ["heading", "table", "heading", "paragraph", "paragraph"]);
  const [asset] = result.assets;
  assert.ok(asset);
  assert.equal(asset.name, "page-2-img-0.jpeg");
  assert.equal(asset.mediaType, "image/jpeg");
  const anchor = result.anchors.find((a) => a.id === asset.anchor);
  assert.deepEqual(anchor, { id: asset.anchor, page: 2, bbox: [72, 144, 360, 432] });
  assert.equal(result.assetBytes?.get(asset.sha256 as string)?.byteLength, asset.byteLength);
  const image = JSON.stringify(result.tree).match(/"url":"([^"]+)"/);
  assert.equal(image?.[1], "page-2-img-0.jpeg");
});

test("an image goes as an image_url", async () => {
  const env = "MISTRAL_TEST_KEY_IMG";
  process.env[env] = "sk-mistral-img";
  const s = stub(ok(ocrImage));
  const c = mistralOcrConverter({
    retention: "provider-terms",
    keyEnv: env,
    fetch: s.fetcher,
    model: "mistral-ocr-4-1",
  });
  const result = await c.convert(input({ bytes: pngBytes, mediaType: "image/png" }));
  const body = s.seen[0]?.body as { model: string; document: { type: string; image_url: string } };
  assert.equal(body.model, "mistral-ocr-4-1");
  assert.equal(body.document.type, "image_url");
  assert.ok(body.document.image_url.startsWith("data:image/png;base64,"));
  assert.equal(result.metadata?.pageCount, 1);
});

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function oversizedImage() {
  const keyEnv = "MISTRAL_TEST_KEY_PIPE";
  process.env[keyEnv] = "sk-mistral-pipe";
  const { fetcher } = stub(ok(ocrPdf));
  const c = mistralOcrConverter({ retention: "provider-terms", keyEnv, fetch: fetcher });
  return { converters: [c], converter: c.id, force: true, limits: { maxBytes: tinyPng.length } };
}

test("Mistral lists an oversized OCR picture with requested bytes", async () => {
  const { document, assets } = await convert(tinyPng, { ...oversizedImage(), assets: true });
  assert.deepEqual(
    document.assets.map((a) => [a.id, a.name]),
    [["p2-img-0.jpeg", "page-2-img-0.jpeg"]],
  );
  assert.ok(document.markdown.includes("![img-0.jpeg](page-2-img-0.jpeg)"));
  assert.equal(assets.size, 0);
  assert.deepEqual(
    document.warnings.map((w) => [w.code, w.asset]),
    [["asset_over_limit", "p2-img-0.jpeg"]],
  );
});

test("Mistral lists an oversized OCR picture without requested bytes silently", async () => {
  const document = await convert(tinyPng, oversizedImage());
  assert.deepEqual(document.warnings, []);
  assert.deepEqual(
    document.assets.map((a) => a.id),
    ["p2-img-0.jpeg"],
  );
});

test("through convert() the document validates and records the producer", async () => {
  const env = "MISTRAL_TEST_KEY_PIPE";
  process.env[env] = "sk-mistral-pipe";
  const s = stub(ok(ocrPdf));
  const c = mistralOcrConverter({ retention: "provider-terms", keyEnv: env, fetch: s.fetcher });
  const { document, assets } = await convert(pdfBytes, {
    converters: [c],
    converter: "mistral-ocr",
    cache: memoryCache(),
    assets: true,
  });
  assert.deepEqual(validate(canonicalDocumentSchema, JSON.parse(JSON.stringify(document))), []);
  assert.equal(document.producer.converter, "mistral-ocr@3");
  assert.equal(document.producer.leavesMachine, true);
  assert.equal(document.producer.retention, "provider-terms");
  assert.match(document.markdown, /# Quarterly report/);
  assert.match(document.markdown, /!\[img-0\.jpeg\]\(page-2-img-0\.jpeg\)/);
  assert.ok(document.segments.length >= 2);
  const pages = new Set(
    document.segments
      .flatMap((seg) => seg.anchors.map((id) => document.anchors.find((a) => a.id === id)))
      .map((a) => (a && "page" in a ? a.page : undefined)),
  );
  assert.deepEqual([...pages].sort(), [1, 2]);
  const asset = document.assets[0];
  assert.ok(asset);
  assert.ok(assets.get(asset.sha256 as string)?.byteLength);
  assert.equal(s.seen.length, 1);
});

test("an unset key fails credential_missing before any request", async () => {
  const env = "MISTRAL_TEST_KEY_UNSET";
  delete process.env[env];
  const s = stub(ok(ocrPdf));
  const c = mistralOcrConverter({ retention: "provider-terms", keyEnv: env, fetch: s.fetcher });
  await assert.rejects(c.convert(input()), { code: "credential_missing" });
  await assert.rejects(
    convert(pdfBytes, { converters: [c], converter: "mistral-ocr", cache: memoryCache() }),
    { code: "credential_missing" },
  );
  assert.equal(s.seen.length, 0);
});

test("a 401 that echoes the key leaves it out of the error and the console", async () => {
  const env = "MISTRAL_TEST_KEY_401";
  const key = "sk-mistral-echoed-secret-401";
  process.env[env] = key;
  const s = stub(
    () =>
      new Response(JSON.stringify({ message: `Unauthorized: bad key ${key}` }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
  );
  const logged: string[] = [];
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  const originals = methods.map((m) => console[m]);
  for (const m of methods)
    console[m] = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
  let error: unknown;
  try {
    const c = mistralOcrConverter({ retention: "provider-terms", keyEnv: env, fetch: s.fetcher });
    await c.convert(input()).catch((e) => {
      error = e;
    });
    assert.ok(JSON.stringify(c.options) && !JSON.stringify(c.options).includes(key));
  } finally {
    methods.forEach((m, i) => {
      console[m] = originals[i] as never;
    });
  }
  const e = error as { code: string; message: string; details: unknown };
  assert.equal(e.code, "convert_failed");
  assert.ok(!e.message.includes(key));
  assert.ok(!JSON.stringify(e.details).includes(key));
  assert.ok(!JSON.stringify(e).includes(key));
  assert.ok(!String((e as unknown as Error).stack).includes(key));
  assert.ok(!logged.join("\n").includes(key));
});

test("a converter that is not named is never used", async () => {
  const env = "MISTRAL_TEST_KEY_UNNAMED";
  process.env[env] = "sk-unnamed";
  const s = stub(ok(ocrPdf));
  const c = mistralOcrConverter({ retention: "provider-terms", keyEnv: env, fetch: s.fetcher });
  const document = await convert(pdfBytes, { converters: [c], cache: memoryCache() });
  assert.notEqual(document.producer.converter, "mistral-ocr@3");
  assert.equal(s.seen.length, 0);
});

test("estimate counts pages and calls without a key or a request", async () => {
  const env = "MISTRAL_TEST_KEY_EST";
  delete process.env[env];
  const s = stub(ok(ocrPdf));
  const c = mistralOcrConverter({ retention: "provider-terms", keyEnv: env, fetch: s.fetcher });
  const e = await c.estimate(input());
  assert.equal(e.calls, 1);
  assert.deepEqual(e.price, {
    usd: 0.008,
    source: "https://docs.mistral.ai/inference/pricing",
    read: "2026-12-20",
  });
  assert.equal(e.pages, 2);
  assert.equal(s.seen.length, 0);
  assert.equal(await c.available(), true);
});

test("a custom id keeps the model's price", async () => {
  const c = mistralOcrConverter({
    retention: "provider-terms",
    keyEnv: "MISTRAL_TEST_KEY_EST",
    id: "ocr-eu",
  });
  const e = await c.estimate(input());
  assert.equal(typeof e.price === "object" && e.price.usd, 0.008);
});

test("AVIF is detected and, with Mistral OCR passed but not named, fails hosted_not_named", async () => {
  const avif = new Uint8Array([
    ...[0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0],
    ...[0x6d, 0x69, 0x66, 0x31, 0x6d, 0x69, 0x61, 0x66],
    ...new Array(40).fill(0),
  ]);
  const c = mistralOcrConverter({ retention: "provider-terms", keyEnv: "MISTRAL_TEST_KEY_AVIF" });
  await assert.rejects(convert(avif, { converters: [c], cache: memoryCache() }), (e: unknown) => {
    const err = e as { code: string; details: { mediaType: string; converters: string[] } };
    return (
      err.code === "hosted_not_named" &&
      err.details.mediaType === "image/avif" &&
      err.details.converters.includes("mistral-ocr")
    );
  });
});

test("a second convert is served from the cache unless forced", async () => {
  const env = "MISTRAL_TEST_KEY_CACHE";
  process.env[env] = "sk-cache";
  const s = stub(ok(ocrPdf));
  const c = mistralOcrConverter({ retention: "provider-terms", keyEnv: env, fetch: s.fetcher });
  const cache = memoryCache();
  const opts = { converters: [c], converter: "mistral-ocr", cache };
  await convert(pdfBytes, opts);
  await convert(pdfBytes, opts);
  assert.equal(s.seen.length, 1);
  await convert(pdfBytes, { ...opts, force: true });
  assert.equal(s.seen.length, 2);
});

test("retention must be provider-terms, and it is part of the options", () => {
  const env = "MISTRAL_TEST_KEY_RET";
  const refused = (retention?: unknown) => {
    try {
      mistralOcrConverter({
        keyEnv: env,
        ...(retention === undefined ? {} : { retention }),
      } as never);
    } catch (e) {
      return e as ConvertError;
    }
    return undefined;
  };
  for (const value of [undefined, "zero", "forever"]) {
    const e = refused(value);
    assert.equal(e?.code, "invalid_input", String(value));
    assert.match(e?.message ?? "", /retention/);
    assert.equal(e?.details?.option, "retention");
  }
  assert.match(refused()?.message ?? "", /"provider-terms"/);
  const c = mistralOcrConverter({ keyEnv: env, retention: "provider-terms" });
  assert.equal(c.retention, "provider-terms");
  assert.equal(c.options?.retention, "provider-terms");
});
