import type { Blockquote, Paragraph, PhrasingContent, Root, RootContent } from "mdast";
import { AnchorBook, anchorBlock, generatedBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult } from "../converter.ts";
import { spoken } from "../converters/captions.ts";
import type { Retention, Warning } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { costOf, type Gateway, gatewayOf, sumOfCosts, type VisionRoute } from "../gateway.ts";
import { readHeader } from "../header.ts";
import { dataUrl } from "../hosted.ts";
import { hostedService, type ServiceFault, type ServiceReply } from "../service.ts";
import { probeMedia, videoPart } from "./decode.ts";
import { type MediaOptions, runnerFrom } from "./ffmpeg.ts";
import { transcribe, type Transcriber } from "./transcript.ts";

export interface VideoConverterOptions {
  route: VisionRoute;
  /** The model's id as the gateway names it. It must take video. */
  model: string;
  /** Name of the environment variable that holds the key. */
  keyEnv: string;
  /** The Cloudflare account, for that route only. */
  accountId?: string;
  /** Default `"zero"`, as for page reading; through Cloudflare only its own `@cf/` models can have it. */
  retention?: Retention;
  /** Converter id; default `"video"`. */
  id?: string;
  /** FFmpeg's path, or a runner. Needed for a video longer than `partS`, over 15 MB, or not MP4. */
  ffmpeg?: MediaOptions["ffmpeg"];
  /** The longest piece sent in one request, in seconds. Default 300, and 60 through Cloudflare, which ends a request after 2 minutes. */
  partS?: number;
  /** Writes down what is said, in place of the model: for a model that does not hear, or for exact times. */
  transcriber?: Transcriber;
  /** fetch used for every request to the gateway; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Changing a prompt or the reading of a reply changes the output: raise it. */
const REVISION = "2";
/** The largest file sent as it is, or cut to; in base64 it stays under the 20 MB that some hosts take. */
const MOST = 15_000_000;
/** Requests under way at the same time. */
const AT_ONCE = 4;
/** Room for the answer about one part. Some hosts stop at a few hundred tokens unless told. */
const MAX_TOKENS = 16_384;

const accepts = [
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
  "video/x-msvideo",
  "video/x-ms-wmv",
  "video/x-flv",
  "video/mpeg",
  "video/mp2t",
  "video/ogg",
  "video/3gpp",
];
const sentAsIs = new Set(["video/mp4", "video/webm"]);

const shown =
  "Watch this whole video and write down what it shows, for people who search for it later. Divide it into " +
  "scenes: a new scene starts when the picture, the slide or the activity changes. Together the scenes cover " +
  "the video from its start to its end. Answer with JSON only, in this form: " +
  '{"scenes":[{"start":"MM:SS","end":"MM:SS","description":"","text":[""]';
const heard = ',"speech":[{"start":"MM:SS","end":"MM:SS","speaker":"","text":""}]';
const rules =
  "}]}. Times count from the start of the video. `description` says in one to three sentences what is seen: people, " +
  "actions, places, objects, and what a chart or diagram shows. `text` lists the text that can be read on " +
  "screen, word for word, one item for each line, without repeats; leave it empty when there is none.";
const speechRules =
  " `speech` lists what is said during the scene, word for word in the language spoken, one item for each sentence or two; " +
  "give `speaker` only when the video shows or says the person's name, and leave `speech` empty when nobody speaks. " +
  "Never put text from the screen in `speech`, nor speech in `text`.";

/** What the model is asked about each part of a video, with speech and without. */
const promptFor = (speech: boolean): string =>
  `${shown}${speech ? heard : ""}${rules}${speech ? speechRules : ""}`;

interface Said {
  startS: number;
  endS: number;
  text: string;
  speaker?: string;
}
interface Scene {
  startS: number;
  endS: number;
  description: string;
  text: string[];
  speech: Said[];
}

/** Seconds of "MM:SS", "H:MM:SS" or a number, with or without a fraction. */
function secondsOf(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined;
  if (typeof value !== "string" || !/^\d{1,5}(?::\d{1,2}){0,2}(?:\.\d{1,6})?$/.test(value.trim())) {
    return undefined;
  }
  return value.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
}

const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const listOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((v) => typeof v === "object" && v !== null) : [];

/** The scenes in a model's answer, on the part's own timeline; undefined when it is not in the form asked for. */
export function readScenes(answer: string, lengthS: number): Scene[] | undefined {
  // The list alone: some models put words or a fence around the answer, or leave out its last brace.
  let given: unknown;
  try {
    given = JSON.parse(answer.slice(answer.indexOf("["), answer.lastIndexOf("]") + 1));
  } catch {
    return undefined;
  }
  if (!Array.isArray(given)) return undefined;
  const span = (item: Record<string, unknown>, startsS: number, endsS: number) => {
    const startS = Math.min(secondsOf(item.start) ?? startsS, lengthS);
    return { startS, endS: Math.min(Math.max(startS, secondsOf(item.end) ?? endsS), lengthS) };
  };
  let lastS = 0;
  return listOf(given).flatMap((item) => {
    const when = span(item, lastS, lengthS);
    lastS = when.endS;
    const text = Array.isArray(item.text) ? item.text.map(textOf).filter((t) => t !== "") : [];
    const speech = listOf(item.speech).flatMap((said): Said[] => {
      const words = textOf(said.text);
      const speaker = textOf(said.speaker);
      return words === ""
        ? []
        : [{ ...span(said, when.startS, when.endS), text: words, ...(speaker ? { speaker } : {}) }];
    });
    const description = textOf(item.description);
    return description === "" && text.length === 0 && speech.length === 0
      ? []
      : [{ ...when, description, text, speech }];
  });
}

/** The gateway's own words for a failure: `{ error: { message } }`, or Cloudflare's `{ errors: [{ message }] }`. */
function explain(gateway: Gateway) {
  return ({ body }: ServiceReply): ServiceFault => {
    const { error, errors } = (body ?? {}) as {
      error?: { message?: unknown };
      errors?: { message?: unknown }[];
    };
    const none = gateway.noZeroHost(typeof body === "string" ? body : JSON.stringify(body));
    if (none) {
      return {
        code: none.code,
        reason: "no_zdr_host",
        message: none.message,
        details: none.details,
      };
    }
    const message = error?.message ?? (Array.isArray(errors) ? errors[0]?.message : undefined);
    return typeof message === "string" ? { message } : {};
  };
}

/** Failures of one part only; any other would meet the next part too. */
const ofOnePart = (e: unknown): e is ConvertError =>
  e instanceof ConvertError &&
  ["request_refused", "too_large", "timeout", "unavailable", "reply_unreadable"].includes(
    String(e.details.reason),
  );

/**
 * A converter for video: what each scene shows, the text on screen as a quote, and what is said, all with
 * their times. Pass it in `converters` and name it. It sends the video to the model you choose.
 */
export function videoConverter(options: VideoConverterOptions): Converter {
  const { id = "video", ffmpeg, transcriber } = options;
  const gateway = gatewayOf(id, options);
  const partS = options.partS ?? (gateway.route === "cloudflare-ai-gateway" ? 60 : 300);
  if (!Number.isFinite(partS) || partS < 10) {
    throw new ConvertError("invalid_input", `${id} partS must be 10 seconds or more`, {
      converter: id,
      option: "partS",
    });
  }
  const { route, model } = gateway;
  const service = hostedService({
    id,
    keyEnv: options.keyEnv,
    explain: explain(gateway),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  // The weaker of the two promises holds for the whole.
  const retention =
    transcriber?.leavesMachine && transcriber.retention !== "zero"
      ? "provider-terms"
      : gateway.retention;
  const prompt = promptFor(transcriber === undefined);
  const mediaOf = (input: ConverterInput): MediaOptions => ({
    ...(ffmpeg === undefined ? {} : { ffmpeg }),
    ...(input.signal ? { signal: input.signal } : {}),
    timeoutMs: input.limits.timeoutMs,
  });

  /** The length, from the file's header or FFmpeg. */
  async function lengthOf(input: ConverterInput): Promise<{ durationS?: number; exact: boolean }> {
    if (runnerFrom({ ffmpeg })) {
      const { durationS, durationExact } = await probeMedia({ bytes: input.bytes }, mediaOf(input));
      return { ...(durationS === undefined ? {} : { durationS }), exact: durationExact };
    }
    const durationS = readHeader(input.bytes)?.durationS;
    return { ...(durationS === undefined ? {} : { durationS }), exact: durationS !== undefined };
  }

  const countOf = (durationS: number): number => Math.max(1, Math.ceil(durationS / partS));

  const whole = (input: ConverterInput, durationS: number): boolean =>
    durationS <= partS && input.bytes.byteLength <= MOST && sentAsIs.has(input.mediaType);

  function partOf(url: string, mediaType: string) {
    if (route === "vercel-ai-gateway") {
      return { type: "file", file: { data: url, media_type: mediaType, filename: "video" } };
    }
    // Cloudflare hands the request to Google as it is, which knows no `video_url` and takes a video here.
    if (route === "cloudflare-ai-gateway" && model.startsWith("google/")) {
      return { type: "image_url", image_url: { url } };
    }
    return { type: "video_url", video_url: { url } };
  }

  async function ask(bytes: Uint8Array, mediaType: string, lengthS: number, input: ConverterInput) {
    const url = dataUrl(mediaType, bytes);
    const reply = (await service.request(`${gateway.baseUrl}/chat/completions`, {
      headers: { "content-type": "application/json", ...gateway.headers },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: MAX_TOKENS,
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: prompt }, partOf(url, mediaType)],
          },
        ],
        // Cloudflare's own models reason at length first, which can take them past its time limit.
        ...(model.startsWith("@cf/") ? { chat_template_kwargs: { enable_thinking: false } } : {}),
        ...gateway.body,
      }),
      timeoutMs: input.limits.timeoutMs,
      ...(input.signal ? { signal: input.signal } : {}),
    })) as { choices?: { message?: { content?: unknown }; finish_reason?: unknown }[] };
    const choice = reply?.choices?.[0];
    const scenes = readScenes(textOf(choice?.message?.content), lengthS);
    if (!scenes) {
      const cut = choice?.finish_reason === "length";
      throw new ConvertError(
        "service_failed",
        `${id}: the model's answer ${cut ? "was cut off; choose a smaller partS" : "is not in the form asked for; try another model"}`,
        { service: id, reason: "reply_unreadable" },
      );
    }
    return { scenes, cost: costOf(reply) };
  }

  return {
    id,
    revision: [REVISION, ...(transcriber ? [transcriber.revision] : [])].join("-"),
    accepts,
    leavesMachine: true,
    retention,
    paid: true,
    deterministic: false,
    options: { route, model, retention, partS, transcriber: transcriber?.id ?? null },
    available: async () => true,
    async estimate(input) {
      const { durationS, exact } = await lengthOf(input);
      return {
        mediaType: input.mediaType,
        bytes: input.bytes.byteLength,
        pages: 1,
        pagesExact: false,
        ...(durationS === undefined
          ? {}
          : {
              durationS,
              durationExact: exact,
              calls: countOf(durationS) + (transcriber?.transcribeFile ? 1 : 0),
            }),
        price: "unknown",
      };
    },
    async convert(input): Promise<ConverterResult> {
      const { durationS } = await lengthOf(input);
      if (durationS === undefined || (!whole(input, durationS) && !runnerFrom({ ffmpeg }))) {
        const why =
          durationS === undefined
            ? "the length of this video cannot be read"
            : `a video longer than ${partS} seconds, over 15 MB, or not MP4 cannot be cut`;
        throw new ConvertError(
          "unavailable",
          `${id}: ${why} without FFmpeg. Pass its path as \`ffmpeg\``,
          { converter: id, reason: "ffmpeg_missing" },
        );
      }
      // Equal parts, so that none is a sliver that a model refuses.
      const count = countOf(durationS);
      const cutAt = (i: number) => (i === count ? durationS : Math.round((durationS * i) / count));
      const parts: { startS: number; endS: number; scenes?: Scene[]; error?: ConvertError }[] = [];
      const costs: (number | undefined)[] = [];
      // One failure that every part would meet ends them all, so that nothing more is paid for.
      const stop = new AbortController();
      const signal = input.signal ? AbortSignal.any([input.signal, stop.signal]) : stop.signal;
      const own: ConverterInput = { ...input, signal };
      const source = { bytes: input.bytes };
      let next = 0;
      const work = async (): Promise<void> => {
        while (next < count) {
          const at = next++;
          const startS = cutAt(at);
          const endS = cutAt(at + 1);
          // Two failures and nothing read: the rest would most likely fail too, and may cost money.
          const done = parts.filter((p) => p !== undefined);
          const [failed] = done;
          if (done.length > 1 && failed?.error && done.every((p) => p.error)) throw failed.error;
          try {
            const asIs = whole(input, durationS);
            const bytes = asIs
              ? input.bytes
              : await videoPart(source, { ...mediaOf(own), startS, endS, maxBytes: MOST });
            const type = asIs ? input.mediaType : "video/mp4";
            const { scenes, cost } = await ask(bytes, type, endS - startS, own);
            costs.push(cost);
            parts[at] = { startS, endS, scenes };
          } catch (e) {
            if (!ofOnePart(e)) throw e;
            parts[at] = { startS, endS, error: e };
          }
        }
      };
      const said = transcriber
        ? transcribe(source, {
            ...mediaOf(own),
            transcriber,
            maxBytes: input.limits.maxInflatedBytes,
            ...(input.hints.language === undefined ? {} : { language: input.hints.language }),
          })
        : undefined;
      const jobs = [said, ...Array.from({ length: Math.min(AT_ONCE, count) }, work)];
      try {
        await Promise.all(jobs);
      } catch (e) {
        stop.abort(e);
        await Promise.allSettled(jobs);
        throw e;
      }
      const transcript = await said;
      const first = parts.find((p) => p.error)?.error;
      if (first && parts.every((p) => p.error)) throw first;

      const book = new AnchorBook();
      const warnings: Warning[] = (transcript?.warnings ?? []).map(({ code, message }) => ({
        code,
        message,
      }));
      const blocks: { atS: number; block: RootContent }[] = [];
      const put = (startS: number, endS: number, block: RootContent) =>
        blocks.push({ atS: startS, block: anchorBlock(block, book.add({ startS, endS })) });
      for (const { startS, endS, scenes = [], error } of parts) {
        if (error) {
          warnings.push({
            code: "part_failed",
            message: `the video from ${startS} to ${endS} seconds was not read: ${error.message}`,
            anchor: book.add({ startS, endS }),
          });
          continue;
        }
        const seenS = Math.max(0, ...scenes.map((s) => s.endS));
        if (scenes.length > 0 && seenS < (endS - startS) / 2) {
          warnings.push({
            code: "times_uncertain",
            message: `the model's times for ${startS} to ${endS} seconds end after ${seenS} seconds, so they may be wrong; try another model`,
            anchor: book.add({ startS, endS }),
          });
        }
        for (const scene of scenes) {
          const from = startS + scene.startS;
          const to = startS + scene.endS;
          if (scene.description) put(from, to, described(scene.description));
          if (scene.text.length > 0) put(from, to, onScreen(scene.text));
          for (const s of transcript ? [] : scene.speech) {
            put(startS + s.startS, startS + s.endS, spoken([s]));
          }
        }
      }
      for (const s of transcript?.segments ?? []) put(s.startS, s.endS, spoken([s]));
      // The sort keeps the order of what starts together: the scene, its text, then speech.
      const tree: Root = {
        type: "root",
        children: blocks.sort((a, b) => a.atS - b.atS).map(({ block }) => block),
      };
      const costUsd = transcriber?.paid ? undefined : sumOfCosts(costs);
      return {
        tree,
        metadata: {
          ...(transcript?.language === undefined ? {} : { language: transcript.language }),
          ...(costUsd === undefined ? {} : { properties: { costUsd } }),
        },
        anchors: book.list(),
        warnings,
        assets: [],
      };
    },
  };
}

/** What is seen, in italics, as page reading writes the description of a figure. */
const described = (text: string): Paragraph =>
  generatedBlock({
    type: "paragraph",
    children: [
      { type: "emphasis", children: [{ type: "text", value: text.replace(/\s+/g, " ") }] },
    ],
  });

/** Text on screen, quoted line by line. */
function onScreen(lines: readonly string[]): Blockquote {
  const children = lines.flatMap((value, i): PhrasingContent[] => [
    ...(i > 0 ? [{ type: "break" } as const] : []),
    { type: "text", value: value.replace(/\s+/g, " ") },
  ]);
  return { type: "blockquote", children: [{ type: "paragraph", children }] };
}
