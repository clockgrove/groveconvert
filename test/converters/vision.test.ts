import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { convert } from "../../src/convert.ts";
import { memoryCache } from "../../src/cache.ts";
import type { ConverterInput } from "../../src/converter.ts";
import { visionConverter, type VisionRoute, visionPrompt } from "../../src/converters/vision.ts";
import { ConvertError } from "../../src/errors.ts";
import { defaultLimits } from "../../src/limits.ts";
import type { LiteParseConfig, LiteParseModule } from "../../src/liteparse-types.ts";
import { canonicalDocumentSchema } from "../../src/schema.ts";
import { validate } from "../support/json-schema.ts";
import { damagedPdf } from "../support/damaged-pdf.ts";

const fixtureFiles: Record<VisionRoute, string> = {
  "vercel-ai-gateway": "vercel-ai-gateway-chat-completion.json",
  openrouter: "openrouter-chat-completion.json",
  "cloudflare-ai-gateway": "cloudflare-ai-gateway-chat-completion.json",
};
const fixture = (route: VisionRoute) =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/hosted/${fixtureFiles[route]}`, import.meta.url), "utf8"),
  );
const baseUrl: Record<VisionRoute, string> = {
  "vercel-ai-gateway": "https://ai-gateway.vercel.sh/v1",
  openrouter: "https://openrouter.ai/api/v1",
  "cloudflare-ai-gateway":
    "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1",
};
const pdfBytes = new Uint8Array(
  readFileSync(new URL("../fixtures/pdf/report.pdf", import.meta.url)),
);
const KEY = "sk-vision-secret-123";
const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

let counter = 0;
const envName = () => {
  const name = `GC_VISION_TEST_KEY_${++counter}`;
  process.env[name] = KEY;
  return name;
};

interface Body {
  model: string;
  provider?: unknown;
  providerOptions?: unknown;
  messages: {
    content: {
      type: string;
      text: string;
      image_url: { url: string };
      file: { file_data: string };
    }[];
  }[];
}
interface Call {
  url: string;
  headers: Headers;
  body: Body;
}
function replay(route: VisionRoute, contents: string[] | ((i: number) => Response)) {
  const calls: Call[] = [];
  const fetchFn = (async (url: unknown, init?: RequestInit) => {
    const i = calls.length;
    calls.push({
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    });
    if (typeof contents === "function") return contents(i);
    const body = fixture(route);
    body.choices[0].message.content = contents[i] ?? contents.at(-1);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { calls, fetch: fetchFn };
}

type Shot = {
  pageNum: number;
  width: number;
  height: number;
  imageBuffer?: Uint8Array;
};
function fakeLiteParse(
  screenshots: Shot[] = [
    { pageNum: 1, width: 1, height: 1, imageBuffer: new Uint8Array([1, 2, 3]) },
    { pageNum: 2, width: 1, height: 1, imageBuffer: new Uint8Array([4, 5, 6]) },
  ],
  totalPages = 2,
) {
  const state = { loads: 0, configs: [] as LiteParseConfig[] };
  const mod: LiteParseModule = {
    LiteParse: class {
      constructor(config: LiteParseConfig) {
        state.configs.push(config);
      }
      async parse() {
        return { totalPages, pages: [], images: [], screenshots, pageErrors: [] };
      }
      async isComplex() {
        return [];
      }
    },
  };
  return {
    state,
    load: async () => {
      state.loads++;
      return mod;
    },
  };
}

const input = (over: Partial<ConverterInput> = {}): ConverterInput => ({
  bytes: pdfBytes,
  mediaType: "application/pdf",
  hints: {},
  limits: defaultLimits,
  depth: 0,
  ...over,
});

const part = (c: Call, n: number) => c.body.messages[0]!.content[n]!;

const pageOf = (
  md: string,
  doc: {
    segments: { start: number; end: number; anchors?: string[] }[];
    anchors: { id: string; page?: number }[];
  },
  page: number,
) => {
  const anchor = doc.anchors.find((a) => a.page === page);
  assert.ok(anchor, `anchor for page ${page}`);
  return doc.segments
    .filter((s) => s.anchors?.includes(anchor.id))
    .map((s) => md.slice(s.start, s.end))
    .join("");
};

for (const route of ["vercel-ai-gateway", "openrouter"] as const) {
  test(`${route}: each page is rendered and sent as an image, one request per page`, async () => {
    const keyEnv = envName();
    const r = replay(route, ["# One\n\nfirst page", "```markdown\n## Two\n\nsecond page\n```"]);
    const lp = fakeLiteParse();
    const c = visionConverter({
      route,
      model: "openai/gpt-5-mini",
      keyEnv,
      fetch: r.fetch,
      liteparse: lp.load,
      dpi: 100,
    });
    const { document } = await convert(pdfBytes, {
      converters: [c],
      converter: "vision",
      cache: memoryCache(),
    }).then((d) => ({ document: d }));
    assert.equal(r.calls.length, 2);
    assert.equal(r.calls[0]!.url, `${baseUrl[route]}/chat/completions`);
    assert.equal(r.calls[0]!.headers.get("authorization"), `Bearer ${KEY}`);
    assert.equal(r.calls[0]!.body.model, "openai/gpt-5-mini");

    assert.equal(part(r.calls[0]!, 0).text, visionPrompt);
    assert.equal(part(r.calls[0]!, 1).type, "image_url");
    assert.match(part(r.calls[0]!, 1).image_url.url, /^data:image\/png;base64,AQID$/);
    assert.match(part(r.calls[1]!, 1).image_url.url, /^data:image\/png;base64,BAUG$/);
    assert.equal(lp.state.configs.at(-1)!.dpi, 100);
    assert.equal(lp.state.configs.at(-1)!.extractScreenshots, true);
    assert.equal(document.producer.converter, "vision@4");
    assert.equal(document.metadata.pageCount, 2);
    assert.deepEqual(validate(canonicalDocumentSchema, document), []);
    assert.match(pageOf(document.markdown, document, 1), /first page/);
    assert.doesNotMatch(pageOf(document.markdown, document, 1), /second/);
    assert.match(pageOf(document.markdown, document, 2), /second page/);
    assert.ok(!document.markdown.includes("```"));
  });
}

test("the document records that content left the machine", async () => {
  const keyEnv = envName();
  const r = replay("openrouter", ["x"]);
  const doc = await convert(pdfBytes, {
    converters: [
      visionConverter({
        route: "openrouter",
        model: "m",
        keyEnv,
        fetch: r.fetch,
        liteparse: fakeLiteParse().load,
      }),
    ],
    converter: "vision",
    cache: memoryCache(),
  });
  assert.equal(doc.producer.leavesMachine, true);
  assert.ok(!JSON.stringify(doc).includes(KEY));
});

test("vision renders an open range through the last PDF page and retains the full count", async () => {
  const r = replay("openrouter", ["second page", "third page", "first page"]);
  const c = visionConverter({ route: "openrouter", model: "m", keyEnv: envName(), fetch: r.fetch });
  const file = readFileSync(new URL("../../benchmark/files/deck.pdf", import.meta.url));
  const options = { converters: [c], converter: "vision", cache: memoryCache() };
  const tail = await convert(file, { ...options, pages: "2-", limits: { maxPages: 2 } });
  assert.deepEqual(
    tail.anchors.map((a) => a.page),
    [2, 3],
  );
  assert.equal(r.calls.length, 2);
  const first = await convert(file, { ...options, pages: "1", limits: { maxPages: 1 } });
  assert.equal(first.metadata.pageCount, 3);
});

test("rendered pages are anchored by LiteParse's page number; a skipped page is warned", async () => {
  const keyEnv = envName();
  const r = replay("openrouter", ["first page", "third page"]);
  const lp = fakeLiteParse(
    [
      { pageNum: 1, width: 1, height: 1, imageBuffer: new Uint8Array([1]) },
      { pageNum: 2, width: 1, height: 1 },
      { pageNum: 3, width: 1, height: 1, imageBuffer: new Uint8Array([3]) },
    ],
    3,
  );
  const c = visionConverter({
    route: "openrouter",
    model: "m",
    keyEnv,
    fetch: r.fetch,
    liteparse: lp.load,
  });
  const doc = await convert(pdfBytes, {
    converters: [c],
    converter: "vision",
    cache: memoryCache(),
  });
  assert.equal(r.calls.length, 2);
  assert.equal(doc.metadata.pageCount, 3);
  assert.match(pageOf(doc.markdown, doc, 3), /third page/);
  assert.match(pageOf(doc.markdown, doc, 1), /first page/);
  const skipped = doc.warnings.filter((w) => w.code === "page_not_rendered");
  assert.equal(skipped.length, 1);
  assert.equal(doc.anchors.find((a) => a.id === skipped[0]!.anchor)?.page, 2);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("an image is sent directly without loading LiteParse", async () => {
  const keyEnv = envName();
  const r = replay("openrouter", ["![x]\n\ntext"]);
  const lp = fakeLiteParse();
  const c = visionConverter({
    route: "openrouter",
    model: "m",
    keyEnv,
    fetch: r.fetch,
    liteparse: lp.load,
  });
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 7, 7]);
  const result = await c.convert(input({ bytes: png, mediaType: "image/png" }));
  assert.equal(lp.state.loads, 0);
  assert.equal(r.calls.length, 1);
  assert.match(part(r.calls[0]!, 1).image_url.url, /^data:image\/png;base64,/);
  assert.equal(result.metadata?.pageCount, 1);
});

test("an unset key fails before any peer load or request", async () => {
  const keyEnv = "GC_VISION_UNSET_KEY";
  delete process.env[keyEnv];
  const r = replay("openrouter", ["x"]);
  const lp = fakeLiteParse();
  const c = visionConverter({
    route: "openrouter",
    model: "m",
    keyEnv,
    fetch: r.fetch,
    liteparse: lp.load,
  });
  await assert.rejects(
    c.convert(input()),
    (e) => e instanceof ConvertError && e.code === "credential_missing",
  );
  assert.equal(r.calls.length, 0);
  assert.equal(lp.state.loads, 0);
});

test("a 401 that echoes the key fails without the key in the error or the logs", async () => {
  const keyEnv = envName();
  const logs: string[] = [];
  const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const k of Object.keys(orig) as (keyof typeof orig)[]) {
    console[k] = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  }
  let error: unknown;
  try {
    const r = replay(
      "openrouter",
      () =>
        new Response(
          JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}`, code: 401 } }),
          {
            status: 401,
            headers: { "content-type": "application/json" },
          },
        ),
    );
    const c = visionConverter({
      route: "openrouter",
      model: "m",
      keyEnv,
      fetch: r.fetch,
      liteparse: fakeLiteParse().load,
    });
    await c.convert(input()).catch((e) => (error = e));
  } finally {
    Object.assign(console, orig);
  }
  assert.ok(error instanceof ConvertError);
  assert.equal(error.code, "convert_failed");
  assert.ok(
    !JSON.stringify({ m: error.message, d: error.details, s: String(error.stack) }).includes(KEY),
  );
  assert.equal(error.details.reason, "credential_rejected");
  assert.ok(!logs.join("\n").includes(KEY));
});

test("describe-style output holds no key", () => {
  const c = visionConverter({ route: "openrouter", model: "m", keyEnv: envName() });
  assert.ok(!JSON.stringify(c.options).includes(KEY));
  assert.deepEqual(c.options, { route: "openrouter", model: "m", retention: "zero" });
});

test("a missing LiteParse peer makes a PDF unavailable", async () => {
  const keyEnv = envName();
  const r = replay("openrouter", ["x"]);
  const c = visionConverter({
    route: "openrouter",
    model: "m",
    keyEnv,
    fetch: r.fetch,
    liteparse: async () => undefined,
  });
  await assert.rejects(
    c.convert(input()),
    (e) => e instanceof ConvertError && e.code === "unavailable",
  );
  assert.equal(r.calls.length, 0);
});

test("construction checks route, model and key variable", () => {
  const keyEnv = "SOME_KEY";
  assert.throws(() => visionConverter({ route: "x" as VisionRoute, model: "m", keyEnv }));
  assert.throws(() => visionConverter({ route: "openrouter", model: " ", keyEnv }));
  assert.throws(() => visionConverter({ route: "openrouter", model: "m", keyEnv: "a b" }));
});

test("estimate counts pages and calls, quotes unknown, and sends nothing", async () => {
  const keyEnv = "GC_VISION_UNSET_KEY";
  delete process.env[keyEnv];
  const r = replay("openrouter", ["x"]);
  const pages = visionConverter({ route: "openrouter", model: "m", keyEnv, fetch: r.fetch });
  const a = await pages.estimate(input());
  assert.ok(a.pages >= 1);
  assert.equal(a.calls, a.pages);
  assert.equal(a.price, "unknown");
  assert.equal(
    (await pages.estimate(input({ bytes: new Uint8Array([1]), mediaType: "image/png" }))).calls,
    1,
  );
  assert.equal(r.calls.length, 0);
});

test("through convert() the second call is cached and force runs again", async () => {
  const keyEnv = envName();
  const r = replay("openrouter", ["cached text"]);
  const c = visionConverter({
    route: "openrouter",
    model: "m",
    keyEnv,
    fetch: r.fetch,
    liteparse: fakeLiteParse().load,
  });
  const cache = memoryCache();
  const opts = { converters: [c], converter: "vision", cache };
  await convert(pdfBytes, opts);
  assert.equal(r.calls.length, 2);
  await convert(pdfBytes, opts);
  assert.equal(r.calls.length, 2);
  await convert(pdfBytes, { ...opts, force: true });
  assert.equal(r.calls.length, 4);
});

test("each route asks for zero data retention with no vendor pin", async () => {
  const keyEnv = envName();
  const image = () => input({ bytes: new Uint8Array([1]), mediaType: "image/png" });
  const gw = replay("vercel-ai-gateway", ["x"]);
  await visionConverter({
    route: "vercel-ai-gateway",
    model: "m/a",
    keyEnv,
    fetch: gw.fetch,
  }).convert(image());
  assert.deepEqual(gw.calls[0]!.body.providerOptions, { gateway: { zeroDataRetention: true } });
  const or = replay("openrouter", ["x"]);
  await visionConverter({ route: "openrouter", model: "m/a", keyEnv, fetch: or.fetch }).convert(
    image(),
  );
  assert.deepEqual(or.calls[0]!.body.provider, { zdr: true });
});

for (const [route, status, body] of [
  [
    "vercel-ai-gateway",
    400,
    { error: { message: "No ZDR providers", type: "no_zdr_providers_available" } },
  ],
  [
    "openrouter",
    404,
    {
      error: {
        message: "No endpoints found matching your data policy (Zero data retention).",
        code: 404,
      },
    },
  ],
] as const) {
  test(`${route}: a model with no zero-data-retention host fails unavailable`, async () => {
    const r = replay(
      route,
      () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    const c = visionConverter({ route, model: "m", keyEnv: envName(), fetch: r.fetch });
    await assert.rejects(
      c.convert(input({ bytes: new Uint8Array([1]), mediaType: "image/png" })),
      (e) =>
        e instanceof ConvertError && e.code === "unavailable" && e.details.reason === "no_zdr_host",
    );
  });
}

test("the replies' reported cost is recorded in metadata.properties.costUsd", async () => {
  const r = replay("openrouter", ["one", "two"]);
  const c = visionConverter({
    route: "openrouter",
    model: "m",
    keyEnv: envName(),
    fetch: r.fetch,
    liteparse: fakeLiteParse().load,
  });
  const doc = await convert(pdfBytes, {
    converters: [c],
    converter: "vision",
    cache: memoryCache(),
  });
  assert.equal(doc.metadata.properties?.costUsd, 0.0004);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("images go as file parts, so the SDK prints no image-part deprecation", async () => {
  const logs: string[] = [];
  const orig = { warn: console.warn, info: console.info, log: console.log };
  for (const k of Object.keys(orig) as (keyof typeof orig)[]) {
    console[k] = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  }
  try {
    const r = replay("openrouter", ["x"]);
    await visionConverter({
      route: "openrouter",
      model: "m",
      keyEnv: envName(),
      fetch: r.fetch,
    }).convert(input({ bytes: new Uint8Array([1]), mediaType: "image/png" }));
  } finally {
    Object.assign(console, orig);
  }
  assert.ok(!logs.join("\n").includes("AISDK_DEP_IMAGE_CONTENT_PART"));
});

test("the prompt asks for a figure line only for a figure on the page", () => {
  assert.match(visionPrompt, /Only when the page shows a figure/);
  assert.match(visionPrompt, /never note that there is no figure, that the page is blank/);
});

const imageInput = () => input({ bytes: new Uint8Array([1]), mediaType: "image/png" });
const noZdrReply = (route: VisionRoute) => (_i: number, body: Call["body"]) => {
  const asksZdr =
    route === "vercel-ai-gateway"
      ? body.providerOptions !== undefined
      : body.provider !== undefined;
  return asksZdr
    ? route === "vercel-ai-gateway"
      ? new Response(
          JSON.stringify({ error: { message: "x", type: "no_zdr_providers_available" } }),
          {
            status: 400,
          },
        )
      : new Response(
          JSON.stringify({ error: { message: "No endpoints found matching your data policy" } }),
          { status: 404 },
        )
    : new Response(JSON.stringify(okBody(route)), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
};
const okBody = (route: VisionRoute) => {
  const b = fixture(route);
  b.choices[0].message.content = "ok";
  return b;
};
function retainingHostOnly(route: VisionRoute) {
  const calls: Call[] = [];
  const fetchFn = (async (url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Call["body"];
    calls.push({ url: String(url), headers: new Headers(init?.headers), body });
    return noZdrReply(route)(calls.length - 1, body);
  }) as typeof fetch;
  return { calls, fetch: fetchFn };
}

for (const route of ["vercel-ai-gateway", "openrouter"] as const) {
  test(`${route}: retention "provider-terms" omits the ZDR requirement and converts on a retaining host`, async () => {
    const r = retainingHostOnly(route);
    const c = visionConverter({
      route,
      model: "m",
      keyEnv: envName(),
      fetch: r.fetch,
      retention: "provider-terms",
    });
    await c.convert(imageInput());
    const body = r.calls[0]!.body;
    assert.ok(!("providerOptions" in body));
    assert.ok(!("provider" in body));
    assert.equal(c.retention, "provider-terms");
    assert.deepEqual(c.options, { route, model: "m", retention: "provider-terms" });
  });

  for (const retention of [undefined, "zero"] as const) {
    test(`${route}: retention ${retention ?? "omitted"} asks for ZDR and a retaining-only model is unavailable`, async () => {
      const r = retainingHostOnly(route);
      const c = visionConverter({
        route,
        model: "m",
        keyEnv: envName(),
        fetch: r.fetch,
        ...(retention ? { retention } : {}),
      });
      await assert.rejects(
        c.convert(imageInput()),
        (e) =>
          e instanceof ConvertError &&
          e.code === "unavailable" &&
          e.details.reason === "no_zdr_host" &&
          e.message.includes("provider-terms"),
      );
      const body = r.calls[0]!.body;
      if (route === "vercel-ai-gateway") {
        assert.deepEqual(body.providerOptions, { gateway: { zeroDataRetention: true } });
      } else assert.deepEqual(body.provider, { zdr: true });
      assert.equal(c.retention, "zero");
      assert.deepEqual(c.options, { route, model: "m", retention: "zero" });
    });
  }
}

test("an invalid retention is invalid_input naming the option", () => {
  assert.throws(
    () =>
      visionConverter({
        route: "openrouter",
        model: "m",
        keyEnv: envName(),
        retention: "forever" as unknown as "zero",
      }),
    (e) =>
      e instanceof ConvertError && e.code === "invalid_input" && e.details.option === "retention",
  );
});

for (const retention of ["zero", "provider-terms"] as const) {
  test(`producer.retention records ${retention}`, async () => {
    const r = replay("openrouter", ["x"]);
    const doc = await convert(pdfBytes, {
      converters: [
        visionConverter({
          route: "openrouter",
          model: "m",
          keyEnv: envName(),
          fetch: r.fetch,
          liteparse: fakeLiteParse().load,
          retention,
        }),
      ],
      converter: "vision",
      cache: memoryCache(),
    });
    assert.equal(doc.producer.retention, retention);
  });
}

test("the pages share one deadline, so none is sent once the time is up", async () => {
  const lite = fakeLiteParse(
    Array.from({ length: 5 }, (_, i) => ({
      pageNum: i + 1,
      width: 1,
      height: 1,
      imageBuffer: new Uint8Array([i]),
    })),
    5,
  );
  let calls = 0;
  const body = fixture("openrouter");
  const slow = (async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 60));
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const converter = visionConverter({
    route: "openrouter",
    model: "openai/gpt-5-mini",
    keyEnv: envName(),
    fetch: slow,
    liteparse: lite.load,
  });
  await assert.rejects(
    async () => converter.convert(input({ limits: { ...defaultLimits, timeoutMs: 100 } })),
    ConvertError,
  );
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(calls <= 2, `${calls} requests`);
});

test("pages that fail are warned about, the rest are kept, and the result is not cached", async () => {
  const shots = Array.from({ length: 5 }, (_, i) => ({
    pageNum: i + 1,
    width: 1,
    height: 1,
    imageBuffer: new Uint8Array([i]),
  }));
  const good = () => {
    const body = fixture("openrouter");
    body.choices[0].message.content = "Read.";
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  };
  const bad = () => new Response("{}", { status: 400 });
  const run = async (failing: number[]) => {
    const { calls, fetch } = replay("openrouter", (i) => (failing.includes(i) ? bad() : good()));
    const converter = visionConverter({
      route: "openrouter",
      model: "openai/gpt-5-mini",
      keyEnv: envName(),
      fetch,
      liteparse: fakeLiteParse(shots, 5).load,
    });
    const cache = memoryCache();
    const options = { converters: [converter], converter: "vision", cache };
    return { calls, go: () => convert(pdfBytes, options) };
  };
  const failed = (doc: Awaited<ReturnType<typeof convert>>) =>
    doc.warnings
      .filter((w) => w.code === "page_failed")
      .map((w) => doc.anchors.find((a) => a.id === w.anchor)?.page);

  const one = await run([1]);
  assert.deepEqual(failed(await one.go()), [2]);
  assert.equal(one.calls.length, 5);
  assert.deepEqual(failed(await one.go()), [], "asked again, not served from the cache");
  const many = await run([1, 2, 3, 4]);
  assert.deepEqual(failed(await many.go()), [2, 3, 4, 5]);
  assert.equal(many.calls.length, 3, "nothing is sent after two failures in a row");
  await assert.rejects((await run([0, 1, 2, 3, 4])).go(), { code: "convert_failed" });
});

test("vision counts a damaged PDF and sends the readable page after a gap", async () => {
  const r = replay("openrouter", ["last page"]);
  const c = visionConverter({ route: "openrouter", model: "m", keyEnv: envName(), fetch: r.fetch });
  const file = damagedPdf(2);
  const doc = await convert(file, {
    converters: [c],
    converter: "vision",
    pages: "2-",
    cache: memoryCache(),
  });
  assert.equal(r.calls.length, 1);
  assert.equal(doc.metadata.pageCount, 3);
  assert.deepEqual(
    doc.anchors.map((a) => a.page),
    [2, 3],
  );
  assert.ok(doc.warnings.some((w) => w.code === "page_not_rendered"));
  assert.equal((await c.estimate(input({ bytes: file }))).pages, 3);
});
