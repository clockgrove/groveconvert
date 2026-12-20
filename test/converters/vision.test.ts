import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { convert } from "../../src/convert.ts";
import { memoryCache } from "../../src/cache.ts";
import type { ConverterInput } from "../../src/converter.ts";
import {
  visionConverter,
  type VisionRoute,
  visionPdfPrompt,
  visionPrompt,
} from "../../src/converters/vision.ts";
import { ConvertError } from "../../src/errors.ts";
import { defaultLimits } from "../../src/limits.ts";
import type { LiteParseConfig, LiteParseModule } from "../../src/liteparse-types.ts";
import { canonicalDocumentSchema } from "../../src/schema.ts";
import { validate } from "../support/json-schema.ts";

const fixtureFiles: Record<VisionRoute, string> = {
  "vercel-ai-gateway": "vercel-ai-gateway-chat-completion.json",
  openrouter: "openrouter-chat-completion.json",
};
const fixture = (route: VisionRoute) =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/hosted/${fixtureFiles[route]}`, import.meta.url), "utf8"),
  );
const baseUrl: Record<VisionRoute, string> = {
  "vercel-ai-gateway": "https://ai-gateway.vercel.sh/v1",
  openrouter: "https://openrouter.ai/api/v1",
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
  imageBytes?: number[];
};
function fakeLiteParse(
  screenshots: Shot[] = [
    { pageNum: 1, width: 1, height: 1, imageBuffer: new Uint8Array([1, 2, 3]) },
    { pageNum: 2, width: 1, height: 1, imageBytes: [4, 5, 6] },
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
    assert.equal(lp.state.configs[0]!.dpi, 100);
    assert.equal(lp.state.configs[0]!.extractScreenshots, true);
    assert.equal(document.producer.converter, "vision@1");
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

test("pdf mode sends the whole PDF and splits the reply at page markers", async () => {
  const keyEnv = envName();
  const reply = "<!-- page 1 -->\n# One\n\nfirst\n\n<!-- page 2 -->\nsecond";
  const r = replay("vercel-ai-gateway", [reply]);
  const lp = fakeLiteParse();
  const c = visionConverter({
    route: "vercel-ai-gateway",
    model: "google/gemini-2.5-flash",
    keyEnv,
    pdf: true,
    fetch: r.fetch,
    liteparse: lp.load,
  });
  const result = await c.convert(input());
  assert.equal(r.calls.length, 1);
  assert.equal(lp.state.loads, 0);

  assert.equal(part(r.calls[0]!, 0).text, visionPdfPrompt);
  assert.equal(part(r.calls[0]!, 1).type, "file");
  assert.match(part(r.calls[0]!, 1).file.file_data, /^data:application\/pdf;base64,/);
  assert.deepEqual(
    result.anchors.map((a) => (a as { page: number }).page),
    [1, 2],
  );
  assert.equal(result.metadata?.pageCount, 2);
  assert.deepEqual(result.warnings, []);
  const anchored = result.tree.children.map((b) => b.data?.anchors);
  assert.deepEqual(anchored, [["a1"], ["a1"], ["a2"]]);
});

test("pdf mode drops page markers outside the PDF's pages with a warning", async () => {
  const keyEnv = envName();
  const reply = "<!-- page 0 -->\nzero\n\n<!-- page 1 -->\none\n\n<!-- page 7 -->\nseven";
  const r = replay("openrouter", [reply]);
  const c = visionConverter({ route: "openrouter", model: "m", keyEnv, pdf: true, fetch: r.fetch });
  const result = await c.convert(input());
  assert.deepEqual(
    result.anchors.map((a) => (a as { page: number }).page),
    [1],
  );
  assert.equal(result.metadata?.pageCount, 2);
  assert.deepEqual(
    result.warnings.map((w) => w.code),
    ["page_marker_out_of_range", "page_marker_out_of_range"],
  );
  assert.match(result.warnings[0]!.message, /marked page 0,/);
  assert.match(result.warnings[1]!.message, /marked page 7,/);
  const doc = await convert(pdfBytes, {
    converters: [c],
    converter: "vision",
    cache: memoryCache(),
  });
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
  assert.ok(!doc.markdown.includes("page 7"));
  assert.match(doc.markdown, /zero[\s\S]*one[\s\S]*seven/);
});

test("pdf mode with only out-of-range markers drops them and keeps the PDF's page count", async () => {
  const keyEnv = envName();
  const r = replay("openrouter", ["<!-- page 9 -->\nnine"]);
  const c = visionConverter({ route: "openrouter", model: "m", keyEnv, pdf: true, fetch: r.fetch });
  const doc = await convert(pdfBytes, {
    converters: [c],
    converter: "vision",
    cache: memoryCache(),
  });
  assert.equal(doc.metadata.pageCount, 2);
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["page_marker_out_of_range", "pages_unmarked"],
  );
  assert.ok(!doc.markdown.includes("page 9"));
  assert.match(doc.markdown, /nine/);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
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

test("a PDF reply without markers lands on page 1 with a warning", async () => {
  const keyEnv = envName();
  const r = replay("openrouter", ["just text"]);
  const c = visionConverter({ route: "openrouter", model: "m", keyEnv, pdf: true, fetch: r.fetch });
  const result = await c.convert(input());
  assert.equal(result.warnings[0]?.code, "pages_unmarked");
  assert.equal(result.tree.children.length, 1);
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
  assert.ok(error.message.includes("[redacted]"));
  assert.ok(!logs.join("\n").includes(KEY));
});

test("describe-style output holds no key", () => {
  const c = visionConverter({ route: "openrouter", model: "m", keyEnv: envName() });
  assert.ok(!JSON.stringify(c.options).includes(KEY));
  assert.deepEqual(c.options, { route: "openrouter", model: "m", pdf: false });
});

test("a missing LiteParse peer makes a PDF in page mode unavailable", async () => {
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
  const whole = visionConverter({
    route: "openrouter",
    model: "m",
    keyEnv,
    pdf: true,
    fetch: r.fetch,
  });
  const a = await pages.estimate(input());
  const b = await whole.estimate(input());
  assert.ok(a.pages >= 1);
  assert.equal(a.calls, a.pages);
  assert.equal(b.calls, 1);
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
