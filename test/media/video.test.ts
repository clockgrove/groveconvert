import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { canonicalDocumentSchema, cite, convert, estimate } from "../../src/index.ts";
import { probeMedia, type Transcriber, videoConverter } from "../../src/media.ts";
import { readScenes, type VideoConverterOptions } from "../../src/media/video.ts";
import { validate } from "../support/json-schema.ts";
import { ffmpeg, mediaFolder, ownTemporaryFolder, skip } from "../support/media.ts";

const { dir, make } = mediaFolder();
const leftovers = ownTemporaryFolder(dir);
const KEY = "video-secret-123";
process.env.GC_VIDEO_KEY = KEY;
const account = "0123456789abcdef0123456789abcdef";

const answer = {
  scenes: [
    {
      start: "00:00",
      end: "00:02",
      description: "A slide with *two* figures.",
      text: ["Quarterly review", "Revenue: $4.2M"],
      speech: [{ start: "00:01", end: "00:02", speaker: "Phoebe", text: "Good morning." }],
    },
    { start: "00:02", end: "00:09", description: "A bar chart.", text: [], speech: [] },
  ],
};
const reply = (content: unknown, more: object = {}) =>
  Response.json({
    choices: [
      { message: { content: typeof content === "string" ? content : JSON.stringify(content) } },
    ],
    usage: { cost: 0.01 },
    ...more,
  });

interface Sent {
  url: string;
  headers: Headers;
  body: Record<string, unknown> & {
    messages: { content: { type: string; text?: string; [k: string]: unknown }[] }[];
  };
}
function gateway(
  options: Partial<VideoConverterOptions> = {},
  answers: (i: number) => Response = () => reply(answer),
) {
  const sent: Sent[] = [];
  const send = (async (url: unknown, init: RequestInit) => {
    sent.push({
      url: String(url),
      headers: new Headers(init.headers),
      body: JSON.parse(String(init.body)),
    });
    return answers(sent.length - 1);
  }) as typeof fetch;
  const converter = videoConverter({
    route: "openrouter",
    model: "google/gemini-3.5-flash",
    keyEnv: "GC_VIDEO_KEY",
    fetch: send,
    ffmpeg,
    ...options,
  });
  return { sent, options: { converters: [converter], converter: "video", force: true } };
}

/** A few seconds of FFmpeg's test picture, with a tone. */
const clip = (name: string, seconds: number): Buffer => {
  const picture = `testsrc=size=320x240:rate=5:duration=${seconds}`;
  const tone = `sine=duration=${seconds}`;
  return readFileSync(make(name, "-f", "lavfi", "-i", picture, "-f", "lavfi", "-i", tone));
};

test("a video becomes scenes, text on screen and speech, each with its time", {
  skip,
}, async () => {
  const { sent, options } = gateway();
  const doc = await convert(clip("a.mp4", 4), options);
  assert.equal(
    doc.markdown,
    [
      "*A slide with \\*two\\* figures.*",
      "> Quarterly review\\\n> Revenue: \\$4.2M",
      "Phoebe: Good morning.",
      "*A bar chart.*\n",
    ].join("\n\n"),
  );
  // The last scene's end is held to the end of the video.
  assert.deepEqual(
    doc.anchors.map((a) => ("startS" in a ? [a.startS, a.endS] : a)),
    [
      [0, 2],
      [1, 2],
      [2, 4],
    ],
  );
  assert.equal(cite(doc.anchors.slice(1, 2)), "00:00:01–00:00:02");
  assert.deepEqual(doc.metadata.properties, { costUsd: 0.01 });
  assert.deepEqual([doc.producer.leavesMachine, doc.producer.retention], [true, "zero"]);
  assert.deepEqual(doc.warnings, []);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
  assert.equal(sent.length, 1);
});

test("each gateway gets the video in its own form, with its own terms", { skip }, async () => {
  const video = clip("b.mp4", 4);
  const url = `data:video/mp4;base64,${video.toString("base64")}`;
  const cases = [
    {
      options: { route: "openrouter" },
      to: "https://openrouter.ai/api/v1/chat/completions",
      part: { type: "video_url", video_url: { url } },
      terms: { provider: { zdr: true } },
    },
    {
      options: { route: "vercel-ai-gateway" },
      to: "https://ai-gateway.vercel.sh/v1/chat/completions",
      part: { type: "file", file: { data: url, media_type: "video/mp4", filename: "video" } },
      terms: { providerOptions: { gateway: { zeroDataRetention: true } } },
    },
    {
      options: {
        route: "cloudflare-ai-gateway",
        accountId: account,
        model: "@cf/qwen/qwen3.8-27b",
      },
      to: `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions`,
      part: { type: "video_url", video_url: { url } },
      terms: { chat_template_kwargs: { enable_thinking: false } },
    },
    {
      options: {
        route: "cloudflare-ai-gateway",
        accountId: account,
        model: "google/gemini-3.5-flash",
        retention: "provider-terms",
      },
      to: `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions`,
      part: { type: "image_url", image_url: { url } },
      terms: {},
    },
  ] as const;
  for (const { options: chosen, to, part, terms } of cases) {
    const { sent, options } = gateway(chosen);
    await convert(video, options);
    const [{ url: asked, headers, body }] = sent as [Sent];
    assert.equal(asked, to);
    assert.equal(headers.get("authorization"), `Bearer ${KEY}`);
    const { messages, ...rest } = body;
    assert.deepEqual(messages[0]?.content[1], part);
    assert.match(messages[0]?.content[0]?.text ?? "", /`speech` lists what is said/);
    const model = "model" in chosen ? chosen.model : "google/gemini-3.5-flash";
    assert.deepEqual(rest, { model, temperature: 0, max_tokens: 16384, ...terms });
    const cloudflare = chosen.route === "cloudflare-ai-gateway";
    assert.equal(headers.get("cf-aig-collect-log"), cloudflare ? "false" : null);
    assert.equal(
      headers.get("cf-aig-skip-cache"),
      cloudflare && !("retention" in chosen) ? "true" : null,
    );
  }
  const { sent, options } = gateway({ retention: "provider-terms" });
  const doc = await convert(video, options);
  assert.equal(sent[0]?.body.provider, undefined);
  assert.equal(doc.producer.retention, "provider-terms");
});

test("a long video is cut, and its times stay those of the whole", { skip }, async () => {
  const { sent, options } = gateway({ partS: 10 });
  const video = clip("c.mkv", 25);
  const plan = await estimate(video, options);
  // Some versions of FFmpeg write a few milliseconds more.
  const { calls, price, durationS = 0 } = plan;
  assert.deepEqual([calls, Math.round(durationS), price], [3, 25, "unknown"]);
  assert.equal(sent.length, 0);
  const doc = await convert(video, options);
  assert.equal(sent.length, 3);
  for (const { body } of sent) {
    const content = body.messages[0]?.content as unknown as [
      unknown,
      { video_url: { url: string } },
    ];
    const { url } = content[1].video_url;
    assert.match(url, /^data:video\/mp4;base64,/);
    const bytes = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
    const part = await probeMedia({ bytes }, { ffmpeg });
    assert.ok(Math.abs((part.durationS ?? 0) - 25 / 3) < 1, String(part.durationS));
    assert.ok(part.audio && part.video);
  }
  const starts = doc.anchors.map((a) => ("startS" in a ? a.startS : -1));
  assert.deepEqual(starts, [0, 1, 2, 8, 9, 10, 17, 18, 19]);
  assert.deepEqual(doc.metadata.properties, { costUsd: 0.03 });
  assert.deepEqual(leftovers(), []);
});

test("a part that fails leaves a warning, and the rest is kept", { skip }, async () => {
  const { sent, options } = gateway({ partS: 10 }, (i) =>
    i === 1 ? reply("I cannot watch videos.") : reply(answer),
  );
  const doc = await convert(clip("d.mp4", 25), options);
  assert.equal(sent.length, 3);
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["part_failed"],
  );
  assert.ok(doc.warnings[0]?.anchor);
  // The cost of the part that failed is not known, but the parts that were read gave theirs.
  assert.deepEqual(doc.metadata.properties, { costUsd: 0.02 });
});

test("it stops paying once two parts failed and none was read", { skip }, async () => {
  const { sent, options } = gateway({ partS: 10 }, () => reply("No."));
  await assert.rejects(convert(clip("e.mp4", 95), options), (e: Error & { details: object }) => {
    assert.match(e.message, /not in the form asked for/);
    assert.deepEqual(e.details, { service: "video", reason: "reply_unreadable" });
    return true;
  });
  assert.ok(sent.length <= 5, String(sent.length));
});

test("a refused key ends the call and stays out of the error", { skip }, async () => {
  const { sent, options } = gateway({}, () =>
    Response.json({ error: { message: `bad key ${KEY}` } }, { status: 401 }),
  );
  await assert.rejects(convert(clip("f.mp4", 4), options), (e: Error & { details: object }) => {
    assert.equal((e.details as { reason: string }).reason, "credential_rejected");
    assert.ok(!e.message.includes(KEY));
    return true;
  });
  assert.equal(sent.length, 1);
});

test("a model that no host serves with zero retention says so", { skip }, async () => {
  const { options } = gateway({}, () =>
    Response.json(
      { error: { message: "No endpoints found matching your data policy" } },
      { status: 404 },
    ),
  );
  await assert.rejects(convert(clip("g.mp4", 4), options), (e: Error & { details: object }) => {
    assert.equal((e as { code?: string }).code, "unavailable");
    assert.equal((e.details as { reason: string }).reason, "no_zdr_host");
    return true;
  });
});

test("times that stop early are doubted", { skip }, async () => {
  const early = { scenes: [{ start: "00:00", end: "00:01", description: "A slide.", text: [] }] };
  const { options } = gateway({}, () => reply(early));
  const doc = await convert(clip("h.mp4", 8), options);
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["times_uncertain"],
  );
});

test("a transcriber's words replace the model's", { skip }, async () => {
  const transcriber: Transcriber = {
    id: "fake",
    revision: "7",
    paid: false,
    leavesMachine: false,
    async transcribe(audio) {
      for await (const _ of audio as AsyncIterable<unknown>);
      const segments = [{ startS: 1.25, endS: 3, text: "Exact words." }];
      return { segments, language: "en", audioS: 4, warnings: [] };
    },
  };
  const { sent, options } = gateway({ transcriber });
  const doc = await convert(clip("i.mp4", 4), options);
  assert.doesNotMatch(sent[0]?.body.messages[0]?.content[0]?.text ?? "", /`speech`/);
  assert.ok(doc.markdown.includes("Exact words."));
  assert.ok(!doc.markdown.includes("Good morning."));
  assert.equal(doc.metadata.language, "en");
  assert.equal(doc.producer.retention, "zero");
});

test("without FFmpeg, a video that has to be cut is refused before it is sent", {
  skip,
}, async () => {
  const without = gateway({ ffmpeg: undefined } as never);
  await convert(clip("j.mp4", 4), without.options);
  assert.equal(without.sent.length, 1);
  await assert.rejects(convert(clip("k.avi", 4), without.options), {
    code: "unavailable",
    message: /without FFmpeg/,
  });
  assert.equal(without.sent.length, 1);
});

test("it runs only when named, and checks its options", () => {
  const base = { route: "openrouter", model: "m", keyEnv: "GC_VIDEO_KEY" } as const;
  assert.throws(() => videoConverter({ ...base, partS: 5 }), { code: "invalid_input" });
  assert.throws(() => videoConverter({ ...base, route: "other" as never }), {
    code: "unavailable",
  });
  assert.throws(
    () => videoConverter({ ...base, route: "cloudflare-ai-gateway", accountId: account }),
    { code: "invalid_input", message: /@cf\// },
  );
  const { paid, leavesMachine } = videoConverter(base);
  assert.deepEqual([paid, leavesMachine], [true, true]);
});

test("answers are read whatever surrounds them", () => {
  const list = JSON.stringify(answer.scenes);
  for (const text of [
    JSON.stringify(answer),
    `\n\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``,
    // As one model writes it: without the last brace.
    `{"scenes": ${list}`,
    list,
  ]) {
    assert.equal(readScenes(text, 9)?.length, 2, text);
  }
  assert.deepEqual(readScenes('{"scenes":[]}', 9), []);
  assert.equal(readScenes("I cannot [watch] videos.", 9), undefined);
  const odd = [
    { start: 70, end: "0:01", description: 5, text: ["On screen", 4], speech: "x" },
    "nonsense",
    { start: "1:02:03", end: "soon", description: "Late.", speech: [{ text: " " }, null] },
    { description: "" },
  ];
  assert.deepEqual(readScenes(JSON.stringify(odd), 90), [
    { startS: 70, endS: 70, description: "", text: ["On screen"], speech: [] },
    { startS: 90, endS: 90, description: "Late.", text: [], speech: [] },
  ]);
});
