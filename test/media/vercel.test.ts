import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { type ConvertError, convert, estimate } from "../../src/index.ts";
import { encodeWav, transcribe, transcriptionConverter } from "../../src/media.ts";
import {
  type VercelAiGatewayTranscriberOptions,
  vercelAiGatewayTranscriber,
} from "../../src/media/vercel.ts";

/** Replies copied from the service's documentation. */
const replies = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/vercel-ai-gateway.json", import.meta.url), "utf8"),
);
const keyEnv = "VERCEL_AI_GATEWAY_TEST_KEY";
const key = "test-key-789";
afterEach(() => {
  delete process.env[keyEnv];
});
const wav = encodeWav({ samples: new Float32Array(16000 * 9), sampleRate: 16000 });

function gateway(
  reply: unknown,
  init?: ResponseInit,
  options?: Partial<VercelAiGatewayTranscriberOptions>,
) {
  process.env[keyEnv] = key;
  const requests: Request[] = [];
  const transcriber = vercelAiGatewayTranscriber({
    keyEnv,
    model: "elevenlabs/scribe-v2",
    fetch: async (url, request) => {
      requests.push(new Request(url, request));
      return Response.json(reply, init);
    },
    ...options,
  });
  return { transcriber, requests };
}

test("a recording goes to the gateway as JSON, and the reply becomes segments", async () => {
  const { transcriber, requests } = gateway(replies.segments);
  const { id, revision, paid, leavesMachine, retention } = transcriber;
  assert.deepEqual(
    [id, revision, paid, leavesMachine, retention],
    ["vercel-ai-gateway", "1-elevenlabs/scribe-v2", true, true, "provider-terms"],
  );
  const out = await transcribe({ bytes: wav }, { transcriber, language: "en-US" });
  assert.deepEqual(out, {
    language: "en",
    audioS: 6.4,
    warnings: [],
    segments: [
      { startS: 0, endS: 1.2, text: "Hello there." },
      { startS: 1.5, endS: 3.1, text: "Hi, how are you?" },
    ],
  });
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.url, "https://ai-gateway.vercel.sh/v4/ai/transcription-model");
  assert.equal(request.method, "POST");
  assert.equal(request.headers.get("authorization"), `Bearer ${key}`);
  assert.equal(request.headers.get("ai-model-id"), "elevenlabs/scribe-v2");
  assert.equal(request.headers.get("ai-gateway-protocol-version"), "0.0.1");
  assert.equal(request.headers.get("ai-transcription-model-specification-version"), "4");
  assert.equal(request.headers.get("content-type"), "application/json");
  const body = (await request.json()) as {
    audio: string;
    mediaType: string;
    providerOptions?: unknown;
  };
  assert.deepEqual(Object.keys(body).sort(), ["audio", "mediaType", "providerOptions"]);
  // The language goes where the model's provider reads it.
  assert.deepEqual(body.providerOptions, { elevenlabs: { languageCode: "en" } });
  assert.equal(body.mediaType, "audio/wav");
  assert.deepEqual(new Uint8Array(Buffer.from(body.audio, "base64")), wav);
});

test("equivalent speech hints warn identically when Vercel cannot pass a language", async () => {
  const model = "mistral/voxtral-mini";
  const { transcriber } = gateway(replies.segments, undefined, { model });
  for (const language of ["fr", "fra", "French", "fr_CA"]) {
    const out = await transcribe({ bytes: wav }, { transcriber, language });
    assert.deepEqual(
      out.warnings,
      [
        {
          code: "language_unsupported",
          message:
            'vercel-ai-gateway: the gateway takes no language for mistral/voxtral-mini, so "fr" was not sent and the model detects it',
        },
      ],
      language,
    );
  }
});

test("the language and the voices go to the provider's own options, or are refused or warned of", async () => {
  const sent = async (options: Partial<VercelAiGatewayTranscriberOptions>, language?: string) => {
    const { transcriber, requests } = gateway(replies.segments, undefined, options);
    const out = await transcribe(
      { bytes: wav },
      { transcriber, ...(language ? { language } : {}) },
    );
    const body = (await requests[0]?.json()) as { providerOptions?: unknown };
    return { revision: transcriber.revision, providerOptions: body.providerOptions, out };
  };

  const scribe = await sent({ speakers: true, retention: "zero" }, "de");
  assert.equal(scribe.revision, "1-elevenlabs/scribe-v2-speakers");
  assert.deepEqual(scribe.providerOptions, {
    gateway: { zeroDataRetention: true },
    elevenlabs: { languageCode: "de", diarize: true },
  });

  const azure = await sent({ model: "microsoft/mai-transcribe-2", speakers: true });
  assert.deepEqual(azure.providerOptions, { azure: { diarization: { enabled: true } } });

  const whisper = await sent({ model: "openai/whisper-1" }, "pt-BR");
  assert.deepEqual(whisper.providerOptions, { openai: { language: "pt" } });
  assert.deepEqual(whisper.out.warnings, []);

  // No language option is known for this provider: the caller is told it was not sent.
  const other = await sent({ model: "mistral/voxtral-mini" }, "fr");
  assert.equal(other.providerOptions, undefined);
  assert.equal(other.out.warnings[0]?.code, "language_unsupported");
  assert.match(other.out.warnings[0]?.message ?? "", /"fr" was not sent/);

  // A model whose reply gives no speakers is refused by name, with no request.
  const requests: unknown[] = [];
  assert.throws(
    () =>
      vercelAiGatewayTranscriber({
        keyEnv,
        model: "openai/whisper-1",
        speakers: true,
        fetch: async () => {
          requests.push(1);
          return Response.json({});
        },
      }),
    (error: ConvertError) =>
      error.code === "invalid_input" &&
      error.details?.option === "speakers" &&
      error.message.includes("openai/whisper-1"),
  );
  assert.equal(requests.length, 0);
});

test("zero retention is asked for in the request", async () => {
  const { transcriber, requests } = gateway(replies.segments, {}, { retention: "zero" });
  assert.equal(transcriber.retention, "zero");
  await transcribe({ bytes: wav }, { transcriber });
  const body = (await (requests[0] as Request).json()) as {
    audio: string;
    mediaType: string;
    providerOptions?: unknown;
  };
  assert.deepEqual(body.providerOptions, { gateway: { zeroDataRetention: true } });
});

test("the media type of a file is read from its bytes when it has none", async () => {
  const { transcriber, requests } = gateway(replies.segments);
  await transcriber.transcribeFile?.({ bytes: wav }, {});
  const body = (await (requests[0] as Request).json()) as {
    audio: string;
    mediaType: string;
    providerOptions?: unknown;
  };
  assert.equal(body.mediaType, "audio/wav");
});

test("ElevenLabs words, with their voices numbered as first heard", async () => {
  const { transcriber } = gateway(replies.elevenlabs);
  const out = await transcribe({ bytes: wav }, { transcriber });
  assert.deepEqual(out, {
    language: out.language,
    audioS: 6.4,
    warnings: [],
    segments: [
      { startS: 0, endS: 1.2, text: "Hello there.", speaker: "Speaker 1" },
      { startS: 1.5, endS: 3.1, text: "Hi, how are you?", speaker: "Speaker 2" },
    ],
  });
});

test("Azure phrases become segments with their speakers", async () => {
  const { transcriber } = gateway(replies.azure);
  const out = await transcribe({ bytes: wav }, { transcriber });
  assert.deepEqual(out.segments, [
    { startS: 0, endS: 1.2, text: "Hello there.", speaker: "Speaker 1" },
    { startS: 1.5, endS: 3.1, text: "Hi, how are you?", speaker: "Speaker 2" },
  ]);
  assert.equal(out.audioS, 9);
  assert.equal(out.language, "en-US");
});

test("top-level words become segments", async () => {
  const words = [
    { text: "Hello", startSecond: 0, endSecond: 0.5 },
    { text: "there.", startSecond: 0.6, endSecond: 1 },
  ];
  const { transcriber } = gateway({ text: "Hello there.", words });
  const out = await transcribe({ bytes: wav }, { transcriber });
  assert.deepEqual(out.segments, [{ startS: 0, endS: 1, text: "Hello there." }]);
});

test("a reply with only text is one segment, with a warning", async () => {
  const { transcriber } = gateway(replies.basic);
  const out = await transcribe({ bytes: wav }, { transcriber });
  assert.deepEqual(out, {
    language: "en",
    audioS: 4.2,
    segments: [{ startS: 0, endS: 4.2, text: replies.basic.text }],
    warnings: [
      {
        code: "no_timestamps",
        message: "vercel-ai-gateway: the reply has no times, so the text is one segment",
      },
    ],
  });
  const none = gateway({ segments: [], warnings: [] }).transcriber;
  await assert.rejects(transcribe({ bytes: wav }, { transcriber: none }), (e: ConvertError) => {
    assert.deepEqual([e.code, e.details.reason], ["service_failed", "unavailable"]);
    return true;
  });
  const silent = gateway({ text: "", segments: [], durationInSeconds: 9 }).transcriber;
  assert.deepEqual(await transcribe({ bytes: wav }, { transcriber: silent }), {
    audioS: 9,
    segments: [],
    warnings: [],
  });
});

/** Recorded from the live gateway, whose replies differ from the documentation's. */
const live = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/vercel-ai-gateway-live.json", import.meta.url), "utf8"),
);

test("models that give each word as a segment still give sentences", async () => {
  const said = [
    "Well, I don't wish to see it anymore, observed Phoebe, turning away her eyes.",
    "It is certainly very like the old portrait.",
  ];
  const run = async (name: string) => {
    assert.ok(live[name].segments.length > 5);
    const { transcriber } = gateway(live[name]);
    return (await transcribe({ bytes: wav }, { transcriber })).segments;
  };
  for (const name of ["deepgram", "assemblyai"]) {
    const segments = await run(name);
    assert.deepEqual(
      segments.map((s) => s.text),
      said,
    );
    assert.equal(segments[0]?.startS, live[name].segments[0].startSecond);
    assert.equal(segments[1]?.endS, live[name].segments.at(-1).endSecond);
  }
  assert.deepEqual(
    (await run("assemblyaiChinese")).map((s) => s.text),
    ["开放时间早上九点至下午五点。"],
  );
});

test("with no length in the reply, the recording's own header gives it", async () => {
  const { transcriber } = gateway(live.gemini);
  const { audioS, segments } = await transcribe({ bytes: wav }, { transcriber });
  assert.deepEqual([audioS, segments[0]?.endS], [9, 9]);
});

test("Deepgram is asked for punctuation, and for the language or to detect it", async () => {
  const sent = async (language?: string, model = "deepgram/nova-3") => {
    const { transcriber, requests } = gateway(live.deepgram, {}, { model });
    await transcribe({ bytes: wav }, { transcriber, ...(language ? { language } : {}) });
    return ((await (requests[0] as Request).json()) as { providerOptions?: unknown })
      .providerOptions;
  };
  assert.deepEqual(await sent(), { deepgram: { smartFormat: true, detectLanguage: true } });
  assert.deepEqual(await sent("pt-BR"), { deepgram: { smartFormat: true, language: "pt" } });
  assert.equal(await sent(undefined, "openai/whisper-1"), undefined);
});

test("the model is required, and retention is checked", () => {
  for (const model of ["", "  ", undefined]) {
    assert.throws(() => vercelAiGatewayTranscriber({ keyEnv, model: model as string }), {
      code: "invalid_input",
    });
  }
  assert.throws(
    () => vercelAiGatewayTranscriber({ keyEnv, model: "m/x", retention: "none" as "zero" }),
    { code: "invalid_input" },
  );
});

test("convert names the service, and estimate gives the length without a request", async () => {
  const { transcriber, requests } = gateway(replies.segments);
  const converter = transcriptionConverter({ transcriber });
  const plan = await estimate(wav, { converters: [converter], converter: converter.id });
  assert.equal(plan.durationS, 9);
  assert.equal(plan.calls, 1);
  await assert.rejects(convert(wav, { converters: [converter] }), { code: "hosted_not_named" });
  assert.equal(requests.length, 0);
  const doc = await convert(wav, { converters: [converter], converter: converter.id });
  assert.match(doc.markdown, /Hello there\./);
  assert.equal(doc.producer.retention, "provider-terms");
});

test("a missing key, a refused key, no zero-retention host, a plan limit and a rate limit are told apart", async () => {
  const at = async (
    reply: unknown,
    status: number,
    init: ResponseInit = {},
    retention?: "zero",
  ) => {
    const { transcriber } = gateway(reply, { status, ...init }, retention ? { retention } : {});
    const e: ConvertError = await transcribe(
      { bytes: wav },
      { transcriber, timeoutMs: 1000 },
    ).catch((x) => x);
    assert.ok(!e.message.includes(key));
    assert.ok(!JSON.stringify(e.details).includes(key));
    return e;
  };
  const refused = await at(replies.nestedError, 401);
  assert.deepEqual(
    [refused.code, refused.details.reason, refused.message],
    [
      "service_failed",
      "credential_rejected",
      `vercel-ai-gateway: the service refused the key in ${keyEnv} (HTTP 401); Invalid API key`,
    ],
  );
  const none = await at(replies.noZdr, 400, {}, "zero");
  assert.deepEqual([none.code, none.details.reason], ["unavailable", "no_zdr_host"]);
  assert.match(none.message, /elevenlabs\/scribe-v2/);
  const plan = await at(replies.zdrPlan, 403, {}, "zero");
  assert.deepEqual(
    [plan.code, plan.details.reason, plan.message],
    ["convert_failed", "request_refused", `vercel-ai-gateway: ${replies.zdrPlan.error}`],
  );
  const limited = await at({ error: "Too many requests" }, 429, {
    headers: { "retry-after": "7" },
  });
  assert.deepEqual(
    [limited.code, limited.details.reason, limited.details.retryAfterS],
    ["service_failed", "over_quota", 7],
  );
  const echoed = await at({ error: `bad key ${key}` }, 401);
  assert.match(echoed.message, /bad key \[redacted\]/);

  const { transcriber, requests } = gateway(replies.segments);
  delete process.env[keyEnv];
  await assert.rejects(transcribe({ bytes: wav }, { transcriber }), { code: "credential_missing" });
  assert.equal(requests.length, 0);
});

test("a file over 400 MB is refused before it is sent", async () => {
  const { transcriber, requests } = gateway(replies.segments);
  const big = { bytes: new Uint8Array(400_000_001) };
  await assert.rejects(transcribe(big, { transcriber }), (e: ConvertError) => {
    assert.deepEqual([e.code, e.details.reason], ["input_refused", "too_large"]);
    return true;
  });
  assert.equal(requests.length, 0);
});
