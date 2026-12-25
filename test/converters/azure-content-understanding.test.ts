import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { convert } from "../../src/convert.ts";
import {
  azureContentUnderstandingConverter,
  type AzureContentUnderstandingOptions,
} from "../../src/converters/azure-content-understanding.ts";
import { canonicalDocumentSchema } from "../../src/schema.ts";
import { validate } from "../support/json-schema.ts";

// Reduced Microsoft Get Result example (2025-11-01). `webvtt` and `recording` are live replies without word times.
const replies = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/azure-content.json", import.meta.url), "utf8"),
);
const origin = "https://example.azure.com";
const base = origin + "/contentunderstanding";
const resultUrl = base + "/analyzerResults/job-1?api-version=2025-11-01";
const wav = Buffer.from("RIFF\x24\0\0\0WAVEfmt ");
const mp4 = Buffer.from("\0\0\0\x10ftypisom\0\0\0\0");
const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010802000000", "hex");
const config = {
  endpointEnv: "GC_CU_ENDPOINT",
  keyEnv: "GC_CU_KEY",
  retention: "provider-terms",
} as const;
for (const name of [config.endpointEnv, config.keyEnv]) {
  const value = process.env[name];
  after(() => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  });
}
process.env[config.endpointEnv] = origin;
process.env[config.keyEnv] = "test";

function replay(reply: unknown, options: Partial<AzureContentUnderstandingOptions> = {}) {
  const ids: string[] = [];
  const requests: Request[] = [];
  let polls = 0;
  const converter = azureContentUnderstandingConverter({
    ...config,
    ...options,
    onOperationId: (id) => ids.push(id),
    fetch: async (url, init) => {
      const request = new Request(url, init);
      requests.push(request);
      if (request.method === "POST")
        return new Response(null, {
          status: 202,
          headers: { "operation-location": resultUrl, "retry-after": "0" },
        });
      return Response.json(polls++ === 0 ? replies.running : reply, {
        headers: { "retry-after": "0" },
      });
    },
  });
  return {
    ids,
    requests,
    options: { converters: [converter], converter: converter.id, force: true },
  };
}

test("Content Understanding posts binary to a named analyzer and maps document page spans", async () => {
  const pdf = readFileSync(new URL("../fixtures/pdf/report.pdf", import.meta.url));
  const { ids, requests, options } = replay(replies.document, { analyzerId: "myAnalyzer" });
  const doc = await convert(pdf, options);
  assert.deepEqual(ids, ["job-1"]);
  assert.deepEqual(
    requests.map((r) => [r.method, r.url]),
    [
      [
        "POST",
        base + "/analyzers/myAnalyzer:analyzeBinary?api-version=2025-11-01&stringEncoding=utf16",
      ],
      ["GET", resultUrl],
      ["GET", resultUrl],
    ],
  );
  for (const r of requests) {
    assert.equal(r.headers.get("Ocp-Apim-Subscription-Key"), "test");
    assert.equal(r.redirect, "error");
  }
  const post = requests[0] as Request;
  assert.equal(post.headers.get("content-type"), "application/pdf");
  assert.deepEqual(Buffer.from(await post.arrayBuffer()), pdf);
  assert.equal(doc.metadata.pageCount, 2);
  assert.equal(doc.markdown, "# CONTOSO\n\nBalance\n");
  assert.deepEqual(doc.anchors, [
    { id: "a1", page: 1 },
    { id: "a2", page: 2 },
  ]);
  assert.deepEqual(doc.segments, [
    { start: 0, end: 9, anchors: ["a1"] },
    { start: 11, end: 18, anchors: ["a2"] },
  ]);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("scans use documentSearch and enforce the returned page count", async () => {
  const { requests, options } = replay(replies.document);
  await assert.rejects(convert(png, { ...options, limits: { maxPages: 1 } }), {
    code: "input_refused",
    details: { limit: "maxPages" },
  });
  assert.match(requests[0]?.url ?? "", /prebuilt-documentSearch:analyzeBinary/);
});

test("audio phrases produce timed transcript blocks without provider markdown", async () => {
  const { requests, options } = replay(replies.audio);
  await assert.rejects(convert(wav, { converters: options.converters }), {
    code: "hosted_not_named",
  });
  assert.equal(requests.length, 0);
  const doc = await convert(wav, options);
  assert.match(requests[0]?.url ?? "", /prebuilt-audioSearch:analyzeBinary/);
  assert.equal(doc.markdown, "Hello\n\nWorld\n");
  assert.deepEqual(doc.anchors, [
    { id: "a1", startS: 0.25, endS: 1.07 },
    { id: "a2", startS: 1.9, endS: 2.98 },
  ]);
  assert.deepEqual(doc.segments, [
    { start: 0, end: 5, anchors: ["a1"] },
    { start: 7, end: 12, anchors: ["a2"] },
  ]);
});

test("video retains overlapping segment and phrase times and resumes without uploading", async () => {
  const first = replay(replies.video);
  const doc = await convert(mp4, first.options);
  assert.match(first.requests[0]?.url ?? "", /prebuilt-videoSearch:analyzeBinary/);
  assert.equal(doc.markdown, "🎥 Intro\n\nWelcome\n");
  assert.deepEqual(doc.anchors, [
    { id: "a1", startS: 0, endS: 8 },
    { id: "a2", startS: 3.5, endS: 7 },
  ]);
  assert.deepEqual(doc.segments, [
    { start: 0, end: 8, anchors: ["a1"] },
    { start: 10, end: 17, anchors: ["a1", "a2"] },
  ]);
  const resumed = replay(replies.video, { operationId: first.ids[0] });
  assert.deepEqual(await convert(mp4, resumed.options), doc);
  assert.deepEqual(
    resumed.requests.map((r) => [r.method, r.url]),
    [
      ["GET", resultUrl],
      ["GET", resultUrl],
    ],
  );
  assert.deepEqual(resumed.ids, []);
});

test("Content Understanding stops on a failed operation", async () => {
  const { requests, options } = replay({ status: "Failed" });
  await assert.rejects(convert(mp4, options), { code: "convert_failed" });
  assert.equal(requests.length, 3);
});

test("a failed or refused analysis gives Azure's own reason", async () => {
  const error = {
    code: "InvalidRequest",
    message: "Invalid request.",
    innererror: { code: "ResourceError", message: "This analyzer needs a model deployment." },
  };
  await assert.rejects(convert(png, replay({ status: "Failed", error }).options), {
    code: "convert_failed",
    message: "azure-content-understanding analysis failed: This analyzer needs a model deployment.",
  });
  const long = { message: "x".repeat(495) + "test-key-of-this-test" };
  process.env[config.keyEnv] = "test-key-of-this-test";
  await assert.rejects(
    convert(png, replay({ status: "Failed", error: long }).options),
    (e: Error) => {
      assert.doesNotMatch(e.message, /test/);
      return true;
    },
  );
  process.env[config.keyEnv] = "test";
  const refusing = azureContentUnderstandingConverter({
    ...config,
    fetch: async () => Response.json({ error }, { status: 404 }),
  });
  const options = { converters: [refusing], converter: refusing.id, force: true };
  await assert.rejects(convert(png, options), {
    message: "azure-content-understanding request failed: This analyzer needs a model deployment.",
    details: { converter: "azure-content-understanding", status: 404 },
  });
});

test("silence gives an empty document", async () => {
  const markdown = "# Audio: 00:00.000 => 00:03.000\n\nTranscript\n```\nWEBVTT\n\n\n```\n";
  const contents = [{ kind: "audioVisual", startTimeMs: 0, endTimeMs: 3000, markdown }];
  const doc = await convert(wav, replay({ status: "Succeeded", result: { contents } }).options);
  assert.equal(doc.markdown, "");
});

test("a video gives its summaries, marked as generated, its cues and a frame for each scene", async () => {
  const { requests, options } = replay(replies.webvtt);
  const doc = await convert(mp4, options);
  assert.equal(requests.length, 3);
  assert.deepEqual(doc.assets, []);
  const at = new Map(doc.anchors.map((a) => [a.id, [a.startS, a.endS]]));
  assert.deepEqual(
    doc.segments.map(({ start, end, anchors, source }) => [
      doc.markdown.slice(start, end).slice(0, 24),
      anchors.map((id) => at.get(id)),
      source,
    ]),
    [
      ["*The video begins with a", [[0.8, 5.6]], "generated"],
      ["*The video transitions t", [[7.9, 14.2]], "generated"],
      ["Speaker 1: I don't wish ", [[8.78, 12.54]], undefined],
      ["Speaker 1: It is certain", [[13.1, 15.18]], undefined],
      ["*The video shifts to a s", [[15.8, 20.6]], "generated"],
    ],
  );
  assert.equal(doc.metadata.language, "en-US");
  assert.deepEqual(doc.metadata.properties, { width: 1280, height: 720 });
  assert.equal(validate(canonicalDocumentSchema, doc).length, 0);

  const frames = async (keyFrames?: "all") => {
    const { options } = replay(undefined);
    const converter = azureContentUnderstandingConverter({
      ...config,
      keyFrames,
      operationId: "job-1",
      fetch: async (url) => {
        const at = /files\/keyFrames\/(\d+)\?/.exec(String(url))?.[1];
        if (at === undefined) return Response.json(replies.webvtt);
        return at === "15800" ? new Response(null, { status: 404 }) : new Response(`jpeg ${at}`);
      },
    });
    return convert(mp4, { ...options, converters: [converter], assets: true });
  };
  const { document: kept } = await frames();
  assert.deepEqual(
    kept.assets.map((a) => [a.name, kept.anchors.find((x) => x.id === a.anchor)?.startS]),
    [
      ["keyFrame.800.jpg", 0.8],
      ["keyFrame.7900.jpg", 7.9],
    ],
  );
  assert.deepEqual(
    kept.warnings.map((w) => w.code),
    ["image_missing"],
  );
  assert.equal((await frames("all")).document.assets.length, 21);
});

test("parts of a video share a frame, and frames keep to the byte limits", async () => {
  const part = (startTimeMs: number, endTimeMs: number, name: string) => ({
    kind: "audioVisual",
    startTimeMs,
    endTimeMs,
    keyFrameTimesMs: [startTimeMs, endTimeMs],
    fields: { Name: { type: "string", valueString: name } },
  });
  const contents = [part(0, 9000, "whole"), part(0, 5000, "one"), part(5000, 9000, "two")];
  const run = async (bytes: (at: string) => string, limits = {}) => {
    const asked: string[] = [];
    const converter = azureContentUnderstandingConverter({
      ...config,
      keyFrames: "all",
      operationId: "job-1",
      fetch: async (url) => {
        const at = /keyFrames\/(\d+)\?/.exec(String(url))?.[1];
        if (at === undefined) return Response.json({ status: "Succeeded", result: { contents } });
        asked.push(at);
        return new Response(bytes(at));
      },
    });
    const { document } = await convert(mp4, {
      converters: [converter],
      converter: converter.id,
      force: true,
      assets: true,
      limits,
    });
    return { asked, document };
  };
  const { asked, document } = await run((at) => at);
  assert.deepEqual(asked, ["0", "5000", "9000"]);
  assert.equal(document.assets.length, 3);
  assert.deepEqual(document.metadata.properties, { Name: "whole" });

  const same = await run(() => "x".repeat(60), { maxInflatedBytes: 100 });
  assert.deepEqual(same.document.warnings, []);
  const large = await run((at) => (at === "5000" ? "x".repeat(101) : at), { maxBytes: 100 });
  assert.deepEqual(
    large.document.warnings.map((w) => [w.code, w.asset]),
    [["asset_over_limit", "keyFrame.5000"]],
  );
  assert.equal(large.document.assets.length, 3);
});

test("the fields of an analyzer become text to search and properties to filter", async () => {
  const fields = {
    Topics: {
      type: "array",
      valueArray: [
        { type: "string", valueString: "Sales" },
        { type: "string", valueString: "Hiring" },
      ],
    },
    Score: { type: "number", valueNumber: 0.5 },
    Held: { type: "date", valueDate: "2026-12-24" },
    People: {
      type: "array",
      valueArray: [
        {
          type: "object",
          valueObject: {
            Name: { type: "string", valueString: "Ada" },
            Role: { type: "string", valueString: "Chair" },
          },
        },
      ],
    },
    Raw: { type: "json", valueJson: { a: 1 } },
    Empty: { type: "string" },
  };
  const contents = [{ ...replies.document.result.contents[0], fields }];
  const doc = await convert(png, replay({ status: "Succeeded", result: { contents } }).options);
  assert.equal(
    doc.markdown,
    'Topics: Sales, Hiring\n\nScore: 0.5\n\nHeld: 2026-12-24\n\nPeople: Name: Ada, Role: Chair\n\nRaw: {"a":1}\n\n# CONTOSO\n\nBalance\n',
  );
  assert.equal(doc.segments[0]?.source, "generated");
  assert.deepEqual(doc.metadata.properties, {
    Topics: ["Sales", "Hiring"],
    Score: 0.5,
    Held: "2026-12-24",
  });
});

test("Azure inserts missing phrases in transcript order", async () => {
  const reply = structuredClone(replies.audio);
  const content = reply.result.contents[0];
  content.markdown = "First\n\nSecond";
  content.transcriptPhrases = ["First", "Middle", "Second", "Third"].map((text, i) => ({
    text,
    startTimeMs: i * 500,
    endTimeMs: (i + 1) * 500,
  }));
  const doc = await convert(wav, replay(reply).options);
  assert.equal(doc.markdown, "First\n\nMiddle\n\nSecond\n\nThird\n");
  assert.deepEqual(
    doc.segments.map((s) => s.anchors),
    [["a1"], ["a2"], ["a3"], ["a4"]],
  );
});

test("Azure accepts dotted analyzer names up to 64 characters", async () => {
  const analyzerId = "invoice.v2".padEnd(64, "a");
  const { requests, options } = replay(replies.document, { analyzerId });
  await convert(png, options);
  assert.equal(
    requests[0]?.url,
    base +
      "/analyzers/" +
      analyzerId +
      ":analyzeBinary?api-version=2025-11-01&stringEncoding=utf16",
  );
  for (const name of ["", analyzerId + "x", "a/b"])
    assert.throws(() => replay(replies.document, { analyzerId: name }), { code: "invalid_input" });
});
