import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { convert } from "../../src/convert.ts";
import { memoryCache } from "../../src/cache.ts";
import { visionConverter, type VisionRoute } from "../../src/converters/vision.ts";
import { ConvertError } from "../../src/errors.ts";
import type { LiteParseConfig, LiteParseModule } from "../../src/liteparse-types.ts";
import { priceFor } from "../../src/prices.ts";
import { quote } from "../../src/hosted.ts";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const KEY = "cf-token-secret-123";
const pdfBytes = new Uint8Array(
  readFileSync(new URL("../fixtures/pdf/report.pdf", import.meta.url)),
);
const chunk = (type: string, data: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, crc]);
};
const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
const png = new Uint8Array(
  Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.from([0, 0]))),
    chunk("IEND", Buffer.alloc(0)),
  ]),
);
const fixture = () =>
  JSON.parse(
    readFileSync(
      new URL("../fixtures/hosted/cloudflare-ai-gateway-chat-completion.json", import.meta.url),
      "utf8",
    ),
  );

let counter = 0;
const envName = () => {
  const name = `GC_VISION_CF_TEST_KEY_${++counter}`;
  process.env[name] = KEY;
  return name;
};

interface Call {
  url: string;
  headers: Headers;
  body: { model: string; provider?: unknown; providerOptions?: unknown };
}
function replay(contents: string[], reply?: () => Response) {
  const calls: Call[] = [];
  const fetchFn = (async (url: unknown, init?: RequestInit) => {
    const i = calls.length;
    calls.push({
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    });
    if (reply) return reply();
    const body = fixture();
    body.choices[0].message.content = contents[i] ?? contents.at(-1);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { calls, fetch: fetchFn };
}

function fakeLiteParse() {
  const mod: LiteParseModule = {
    LiteParse: class {
      constructor(_config: LiteParseConfig) {}
      async parse() {
        return {
          totalPages: 2,
          pages: [],
          images: [],
          screenshots: [
            { pageNum: 1, width: 1, height: 1, imageBuffer: new Uint8Array([1, 2, 3]) },
            { pageNum: 2, width: 1, height: 1, imageBuffer: new Uint8Array([4, 5, 6]) },
          ],
          pageErrors: [],
        };
      }
      async isComplex() {
        return [];
      }
    },
  };
  return async () => mod;
}

const make = (over: Record<string, unknown>, f: typeof fetch) =>
  visionConverter({
    route: "cloudflare-ai-gateway",
    accountId: ACCOUNT,
    model: "@cf/google/gemma-4-26b-a4b-it",
    keyEnv: envName(),
    fetch: f,
    ...over,
  });

const run = (c: ReturnType<typeof make>, bytes: Uint8Array) =>
  convert(bytes, { converters: [c], converter: "vision", name: "a.png", cache: memoryCache() });

async function viaRoute(route: VisionRoute, bytes: Uint8Array, replies: string[]) {
  const r = replay(replies);
  const c = visionConverter({
    route,
    ...(route === "cloudflare-ai-gateway" ? { accountId: ACCOUNT } : {}),
    model: "@cf/google/gemma-4-26b-a4b-it",
    keyEnv: envName(),
    fetch: r.fetch,
    liteparse: fakeLiteParse(),
  });
  return { r, doc: await run(c, bytes) };
}

test("cloudflare-ai-gateway gives the same output as openrouter for an image", async () => {
  const cf = await viaRoute("cloudflare-ai-gateway", png, ["# Hello\n\nWorld"]);
  const or = await viaRoute("openrouter", png, ["# Hello\n\nWorld"]);
  assert.equal(cf.doc.markdown, or.doc.markdown);
  assert.deepEqual(cf.doc.segments, or.doc.segments);
  assert.deepEqual(cf.doc.anchors, or.doc.anchors);
  const call = cf.r.calls[0]!;
  assert.equal(
    call.url,
    `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1/chat/completions`,
  );
  assert.equal(call.headers.get("authorization"), `Bearer ${KEY}`);
  assert.equal(call.body.model, "@cf/google/gemma-4-26b-a4b-it");
  assert.equal(call.body.provider, undefined);
  assert.equal(call.body.providerOptions, undefined);
});

test("cloudflare-ai-gateway gives the same output as openrouter for a 2-page PDF", async () => {
  const replies = ["# One\n\nfirst page", "## Two\n\nsecond page"];
  const cf = await viaRoute("cloudflare-ai-gateway", pdfBytes, replies);
  const or = await viaRoute("openrouter", pdfBytes, replies);
  assert.equal(cf.r.calls.length, 2);
  assert.equal(cf.doc.markdown, or.doc.markdown);
  assert.deepEqual(cf.doc.segments, or.doc.segments);
  assert.deepEqual(cf.doc.anchors, or.doc.anchors);
  assert.equal(cf.doc.metadata.pageCount, 2);
  assert.match(cf.doc.markdown, /second page/);
});

test("same output needs a valid accountId on cloudflare, and accountId is refused elsewhere", () => {
  const f = replay(["x"]).fetch;
  for (const accountId of [undefined, "", "abc", `${ACCOUNT}0`, "g".repeat(32), 12 as never]) {
    assert.throws(
      () =>
        visionConverter({
          route: "cloudflare-ai-gateway",
          accountId,
          model: "@cf/m",
          keyEnv: envName(),
          fetch: f,
        }),
      (e: unknown) =>
        e instanceof ConvertError &&
        e.code === "invalid_input" &&
        e.details?.option === "accountId" &&
        /32-character/.test(e.message),
    );
  }
  for (const route of ["openrouter", "vercel-ai-gateway"] as const) {
    assert.throws(
      () =>
        visionConverter({
          route,
          accountId: ACCOUNT,
          model: "@cf/m",
          keyEnv: envName(),
          fetch: f,
        }),
      (e: unknown) =>
        e instanceof ConvertError &&
        e.code === "invalid_input" &&
        e.details?.option === "accountId" &&
        /only to route "cloudflare-ai-gateway"/.test(e.message),
    );
  }
});

test("same output: the account id is not part of the converter options", () => {
  const c = make({}, replay(["x"]).fetch);
  assert.deepEqual(c.options, {
    route: "cloudflare-ai-gateway",
    model: "@cf/google/gemma-4-26b-a4b-it",
    retention: "zero",
  });
});

test("zero data retention is the default, for the models Cloudflare hosts itself", async () => {
  for (const over of [{}, { retention: "zero" }]) {
    const r = replay(["ok"]);
    const c = make(over, r.fetch);
    assert.equal(c.retention, "zero");
    const doc = await run(c, png);
    assert.equal(doc.producer.retention, "zero");
    assert.equal(r.calls[0]!.headers.get("cf-aig-skip-cache"), "true");
  }
});

test("zero data retention is refused, before any request, for another maker's model", async () => {
  const model = "google/gemini-3.5-flash";
  const r = replay(["ok"]);
  for (const over of [{ model }, { model, retention: "zero" }]) {
    assert.throws(
      () => make(over, r.fetch),
      (e: unknown) =>
        e instanceof ConvertError &&
        e.code === "invalid_input" &&
        e.details?.option === "retention" &&
        e.message.includes("provider-terms"),
    );
  }
  assert.equal(r.calls.length, 0);
  const doc = await run(make({ model, retention: "provider-terms" }, r.fetch), png);
  assert.equal(doc.producer.retention, "provider-terms");
});

test('zero data retention "provider-terms" does not skip the cache, and converts', async () => {
  const r = replay(["ok"]);
  const c = make({ retention: "provider-terms" }, r.fetch);
  const doc = await run(c, png);
  assert.equal(c.retention, "provider-terms");
  assert.equal(doc.producer.retention, "provider-terms");
  assert.equal(r.calls[0]!.headers.get("cf-aig-skip-cache"), null);
});

test("logging is turned off for both retentions", async () => {
  for (const retention of ["zero", "provider-terms"]) {
    const r = replay(["ok"]);
    await run(make({ retention }, r.fetch), png);
    assert.equal(r.calls[0]!.headers.get("cf-aig-collect-log"), "false");
  }
});

test("price row for cloudflare-ai-gateway is unknown per page", () => {
  assert.equal(quote("vision:cloudflare-ai-gateway", "any/model", 3), "unknown");
  assert.equal(priceFor("vision:cloudflare-ai-gateway", "any/model")?.model, "*");
});

test("a refused request gives the service's own reason", async () => {
  const body = { success: false, errors: [{ code: 2001, message: "Please configure AI Gateway" }] };
  const refusing = make({}, async () => Response.json(body, { status: 400 }));
  await assert.rejects(run(refusing, png), {
    code: "convert_failed",
    message: "vision request failed: Please configure AI Gateway",
  });
  const silent = make({}, async () => new Response("", { status: 400 }));
  await assert.rejects(run(silent, png), { message: "vision request failed: HTTP 400" });
});
