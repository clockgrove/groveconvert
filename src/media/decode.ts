import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as breathe } from "node:timers/promises";
import { ConvertError, refuse } from "../errors.ts";
import {
  checkSource,
  decodeFailed,
  DEFAULT_MAX_BYTES,
  type FfmpegResult,
  inOutputFolder,
  logTail,
  type MediaOptions,
  type MediaSource,
  needRunner,
  openInput,
  runJob,
  runnerFrom,
} from "./ffmpeg.ts";
import { isMpegStream } from "./kind.ts";
import { Resampler } from "./resample.ts";
import { type AudioSamples, isWav, openOutput, openSource, readWav, readWavFormat } from "./wav.ts";

/** Changes whenever `decodeAudio`, `audioChunks` or `videoFrames` may return something else for the same input. */
export const mediaRevision = "2";

export interface MediaInfo {
  /** Read from the header, without decoding. Absent when the file does not say. */
  durationS?: number;
  /** False when guessed, as from an MP3's bit rate, or absent. */
  durationExact: boolean;
  audio?: { codec: string; sampleRate: number; channels: number };
  /** Absent when the only picture is cover art. */
  video?: { codec: string; width: number; height: number };
}

/**
 * One stretch of a recording. Stretches that follow on from each other give together exactly what the
 * whole gives. Each is decoded from the start of the file, as seeking is not exact in every format.
 */
export interface StretchOptions {
  /** Where the stretch starts, in seconds. Default 0. */
  startS?: number;
  /** The longest the stretch may be, in seconds. Default: to the end. */
  maxS?: number;
  /** Called when nothing comes after this stretch, before its last item, or its end if it has none. */
  onEnd?: () => void;
}

export interface DecodeAudioOptions extends MediaOptions, StretchOptions {
  sampleRate: number;
  /** Most decoded bytes, at 2 per sample; more is refused with `input_refused`. Default 512 MiB. */
  maxBytes?: number;
}

export interface VideoFrame {
  startS: number;
  /** When the next frame starts, or the video ends. */
  endS: number;
  image: Uint8Array;
  mediaType: "image/png" | "image/jpeg";
}

export interface VideoFrameOptions extends MediaOptions, StretchOptions {
  /** Scene change that opens a frame, above 0 and below 1. Default 0.4. */
  sceneThreshold?: number;
  /** A frame at least this often, in seconds. Default 10. */
  everyS?: number;
  /** A wider picture is made this wide, in pixels. Default 512. */
  maxWidth?: number;
  /** Default "image/png". */
  mediaType?: VideoFrame["mediaType"];
  /** Total for all frames; links and other non-files are always refused. Default 512 MiB. */
  maxBytes?: number;
}

function invalid(message: string, option: string): ConvertError {
  return new ConvertError("invalid_input", message, { option });
}

function checkPositive(value: number | undefined, option: string): void {
  if (value === undefined || (Number.isFinite(value) && value > 0)) return;
  throw invalid(`${option} must be a positive number, got ${String(value)}`, option);
}

function checkStretch({ startS, maxS }: StretchOptions): void {
  if (startS !== undefined && !(Number.isFinite(startS) && startS >= 0)) {
    throw invalid(`startS must be 0 or more, got ${String(startS)}`, "startS");
  }
  checkPositive(maxS, "maxS");
}

function checkPositiveInteger(value: number | undefined, option: string): void {
  if (value === undefined || (Number.isSafeInteger(value) && value > 0)) return;
  throw invalid(`${option} must be a positive integer, got ${String(value)}`, option);
}

/** Whether a source is a WAV that is read without FFmpeg, with its layout. */
async function plainWav(source: MediaSource) {
  const file = await openSource(source);
  try {
    const format = isWav(await file.read(0, 12)) ? await readWavFormat(file) : undefined;
    if (format) return { file, format };
  } catch (e) {
    await file.close();
    throw e;
  }
  await file.close();
  return undefined;
}

const channelLayouts: Record<string, number> = { mono: 1, stereo: 2, downmix: 2, quad: 4 };

function channelCount(layout: string): number {
  const named = channelLayouts[layout];
  if (named !== undefined) return named;
  const counted = /^(\d+) channels?/.exec(layout);
  if (counted) return Number(counted[1]);
  // "5.1(side)", "7.1.4": main, low and height channels.
  const dotted = /^\d+(?:\.\d+)+/.exec(layout);
  return dotted ? dotted[0].split(".").reduce((sum, n) => sum + Number(n), 0) : 0;
}

/**
 * What FFmpeg says of its input. Only its own lines count: those have an indent of exactly two, where a
 * title or a comment in the file, which may say anything, comes further in.
 */
export function parseProbe(stderr: string): MediaInfo {
  const lines = stderr.split(/\r?\n/);
  const info: MediaInfo = { durationExact: false };
  for (const line of lines) {
    const d = /^ {2}Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?),/.exec(line);
    if (d && info.durationS === undefined) {
      info.durationS = Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]);
      info.durationExact = !stderr.includes("Estimating duration from bitrate");
    }
    const s = /^ {2}Stream #0:\d+\S*: (Audio|Video): ([^\s,]+)(.*)$/.exec(line);
    if (!s) continue;
    const [, kind, codec, rest] = s as unknown as [string, string, string, string];
    if (kind === "Audio" && !info.audio) {
      const a = /, (\d+) Hz, ([^,]+)/.exec(rest);
      info.audio = {
        codec,
        sampleRate: Number(a?.[1] ?? 0),
        channels: channelCount(a?.[2]?.trim() ?? ""),
      };
    } else if (kind === "Video" && !info.video && !rest.includes("(attached pic)")) {
      const v = /, (\d+)x(\d+)(?=[\s,]|$)/.exec(rest);
      info.video = { codec, width: Number(v?.[1] ?? 0), height: Number(v?.[2] ?? 0) };
    }
  }
  return info;
}

/**
 * Each frame that FFmpeg's `showinfo` filters report, in order. `filter` is the filter's place in the chain,
 * and `at` the time without the rounding of `time`, which in some versions is to six digits.
 */
export function parseFrames(
  stderr: string,
): { filter: number; pts: string; time: number; at: number }[] {
  const frames: { filter: number; pts: string; time: number; at: number }[] = [];
  let unit = Number.NaN;
  for (const line of stderr.split(/\r?\n/)) {
    const base = /^\[Parsed_showinfo_\d+ @ \S+\] config in time_base: (\d+)\/(\d+)/.exec(line);
    if (base) unit = Number(base[1]) / Number(base[2]);
    const m =
      /^\[Parsed_showinfo_(\d+) @ \S+\].*?\bn:\s*\d+\s+pts:\s*(\S+)\s.*?\bpts_time:\s*(\S+)/.exec(
        line,
      );
    if (!m) continue;
    const [, filter, pts, printed] = m as unknown as [string, string, string, string];
    const time = Math.max(0, Number(printed));
    const at = Number(pts) * unit;
    frames.push({ filter: Number(filter), pts, time, at: Number.isFinite(at) ? at : time });
  }
  return frames;
}

/**
 * Runs a job that uses one stream. In MPEG transport and program streams FFmpeg counts time from the start
 * of the streams in use, so with sound alone in use, sound that starts late would seem to start at 0. There
 * a second output takes one frame of the `other` stream, which puts it in use; a file for which that fails,
 * as one without such a stream, is read without it.
 */
async function runOnTimeline(
  source: MediaSource,
  dir: string,
  other: "0:V:0" | "0:a:0",
  run: (extra: readonly string[]) => Promise<FfmpegResult>,
): Promise<FfmpegResult> {
  const file = await openSource(source);
  const head = await file.read(0, 256).finally(() => file.close());
  if (isMpegStream(head)) {
    const result = await run(["-map", other, "-frames", "1", "-f", "null", "-"]);
    if (result.code === 0) return result;
    await emptyFolder(dir);
  }
  return run([]);
}

async function emptyFolder(dir: string): Promise<void> {
  for (const name of await readdir(dir))
    await rm(join(dir, name), { recursive: true, force: true });
}

/** FFmpeg prints the input's path, which could hold text that looks like its report. */
function withoutPath(result: FfmpegResult, input: string): string {
  return input === "" ? result.stderr : result.stderr.replaceAll(input, "");
}

const noStream = (stderr: string): boolean => /matches no streams/.test(stderr);

/** Reads a file's duration and streams from its header. */
export async function probeMedia(
  source: MediaSource,
  options: MediaOptions = {},
): Promise<MediaInfo> {
  checkSource(source);
  options.signal?.throwIfAborted();
  const wav = await plainWav(source);
  if (wav) {
    await wav.file.close();
    const { codec, sampleRate, channels, bits, dataBytes } = wav.format;
    return {
      durationS: dataBytes / ((bits / 8) * channels * sampleRate),
      durationExact: true,
      audio: { codec, sampleRate, channels },
    };
  }
  const runner = needRunner(options);
  for await (const info of inOutputFolder(async function* (dir) {
    let path = "";
    const result = await runJob(runner, source, options, dir, 0, ({ input }) => {
      path = input;
      return openInput(input);
    });
    // Without an output FFmpeg ends with an error, so its report tells whether it read the file.
    if (!/^Input #0, /m.test(result.stderr)) {
      throw decodeFailed(`FFmpeg could not read the file: ${logTail(result.stderr)}`);
    }
    yield parseProbe(withoutPath(result, path));
  })) {
    return info;
  }
  throw new Error("unreachable");
}

/** A time as FFmpeg reads one, which is to the microsecond. */
const seconds = (s: number): string => s.toFixed(6);

/** The first sample of a stretch, and the first after it: where one stretch ends the next starts. */
function sampleRange({ startS = 0, maxS, sampleRate }: DecodeAudioOptions): [number, number] {
  // A place between two samples must round alike for `3 * 0.1` and `0.2 + 0.1`, which differ a little.
  const sample = (s: number) => Math.round(Number((s * sampleRate).toFixed(5)));
  return [sample(startS), maxS === undefined ? Number.POSITIVE_INFINITY : sample(startS + maxS)];
}

/**
 * Writes the sound from the start of the file to a second past the stretch, in one format with its times. Where the
 * channels or the rate change within a file, FFmpeg starts its filters again, and what counts from the
 * start of the file, as filling and cutting do, is then wrong; here nothing does. It starts where the file
 * does because FFmpeg leaves out a gap of less than 0.1 seconds, which moves all that comes after.
 */
async function writeEven(
  source: MediaSource,
  options: DecodeAudioOptions,
  dir: string,
  maxBytes: number,
): Promise<string> {
  const { sampleRate, startS = 0, maxS } = options;
  const until = maxS === undefined ? "" : `,atrim=end=${seconds(startS + maxS + 1)}`;
  const name = "even.mov";
  // The second more, and what the container itself takes.
  const around = 2 * sampleRate + 1024 * 1024;
  const result = await runOnTimeline(source, dir, "0:V:0", (extra) =>
    runJob(needRunner(options), source, options, dir, maxBytes + around, ({ input, output }) => [
      ...openInput(input, "error"),
      "-map",
      "0:a:0",
      "-af",
      `aresample=${sampleRate}:async=1${until}`,
      "-ac",
      "1",
      "-c:a",
      "pcm_s16le",
      `file:${join(output, name)}`,
      ...extra,
    ]),
  );
  if (result.code !== 0) {
    throw decodeFailed(`FFmpeg could not decode the audio: ${logTail(result.stderr)}`, {
      exitCode: result.code,
    });
  }
  const path = join(dir, name);
  // The next run gets this path, so what it leads to is checked here.
  await (await openOutput(path)).close();
  return path;
}

/** About the most samples resampled at once. */
const MADE_AT_ONCE = 1 << 16;

/** The decoded audio in pieces of any size, from the start of the stretch. `even`: made by `writeEven`. */
async function* decoded(
  source: MediaSource,
  options: DecodeAudioOptions,
  even = false,
): AsyncGenerator<Float32Array> {
  checkSource(source);
  const { sampleRate, signal, onEnd } = options;
  checkPositiveInteger(sampleRate, "sampleRate");
  checkStretch(options);
  checkPositiveInteger(options.maxBytes, "maxBytes");
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const [start, end] = sampleRange(options);
  signal?.throwIfAborted();
  const tooLong = () =>
    refuse("maxBytes", `The decoded audio is larger than the limit of ${maxBytes} bytes`, {
      reason: "output_too_large",
    });

  const wav = await plainWav(source);
  if (wav) {
    try {
      const { bits, channels, dataBytes, sampleRate: from } = wav.format;
      const have = Math.round((dataBytes / ((bits / 8) * channels) / from) * sampleRate);
      let left = Math.max(0, Math.min(have, end) - start);
      if (left * 2 > maxBytes) throw tooLong();
      if (have <= end) onEnd?.();
      if (left === 0) return;
      let skip = start;
      const resampler = new Resampler(from, sampleRate);
      const step = Math.max(1, Math.floor((MADE_AT_ONCE * from) / sampleRate));
      for await (const piece of readWav(wav.file, wav.format)) {
        for (let at = 0; at < piece.length; at += step) {
          // Bytes in memory are read without a pause, and a signal or a timer needs one to be heard.
          await breathe();
          signal?.throwIfAborted();
          const made = resampler.push(piece.subarray(at, at + step));
          const out = made.subarray(skip).subarray(0, left);
          skip -= Math.min(skip, made.length);
          left -= out.length;
          if (out.length > 0) yield out;
          if (left === 0) return;
        }
      }
      yield resampler.flush().subarray(skip).subarray(0, left);
    } finally {
      await wav.file.close();
    }
    return;
  }

  const runner = needRunner(options);
  // One sample more than wanted tells whether the recording goes on.
  const more = end < Number.POSITIVE_INFINITY ? 1 : 0;
  const trim = [
    ...(start > 0 ? [`start_sample=${start}`] : []),
    ...(more ? [`end_sample=${end + more}`] : []),
  ].join(":");
  yield* inOutputFolder(async function* (dir) {
    const args = (paths: { input: string; output: string }, extra: readonly string[]) => [
      // Its times are those of the file it was made from, also when it starts late.
      ...(even ? ["-copyts"] : []),
      ...openInput(paths.input),
      "-map",
      "0:a:0",
      "-af",
      // Silence fills a late start and gaps, so a sample's place gives its time in the file.
      `aresample=${sampleRate}:async=1:first_pts=0${trim && `,atrim=${trim}`}`,
      "-ac",
      "1",
      "-c:a",
      "pcm_s16le",
      "-f",
      "s16le",
      `file:${join(paths.output, "audio.pcm")}`,
      ...extra,
    ];
    const result = await runOnTimeline(source, dir, "0:V:0", (extra) =>
      runJob(runner, source, options, dir, maxBytes + more * 2, (paths) => args(paths, extra)),
    );
    if (result.code !== 0) {
      if (noStream(result.stderr)) {
        throw decodeFailed("The file has no audio", { reason: "no_audio" });
      }
      throw decodeFailed(`FFmpeg could not decode the audio: ${logTail(result.stderr)}`, {
        exitCode: result.code,
      });
    }
    const path = join(dir, "audio.pcm");
    if (!even && /^\[[^\]]*\] Reconfiguring filter graph/m.test(result.stderr)) {
      await rm(path, { recursive: true, force: true });
      yield* decoded({ path: await writeEven(source, options, dir, maxBytes) }, options, true);
      return;
    }
    const file = await openOutput(path);
    try {
      const dataBytes = Math.min(file.size, (end - start) * 2);
      if (dataBytes > maxBytes) throw tooLong();
      if (file.size === dataBytes) onEnd?.();
      const format = { codec: "", sampleRate, channels: 1, bits: 16, float: false };
      for await (const piece of readWav(file, { ...format, dataStart: 0, dataBytes })) {
        signal?.throwIfAborted();
        yield piece;
      }
    } finally {
      await file.close();
    }
  });
}

/** The first audio stream, or a stretch of it, mixed to mono. Time 0 is the file's time 0: silence fills a late start and gaps. */
export async function decodeAudio(
  source: MediaSource,
  options: DecodeAudioOptions,
): Promise<AudioSamples> {
  const pieces: Float32Array[] = [];
  let length = 0;
  for await (const piece of decoded(source, options)) {
    pieces.push(piece);
    length += piece.length;
  }
  const samples = new Float32Array(length);
  let at = 0;
  for (const piece of pieces) {
    samples.set(piece, at);
    at += piece.length;
  }
  const { sampleRate } = options;
  return { samples, sampleRate, startS: sampleRange(options)[0] / sampleRate };
}

/**
 * The same in pieces, so a long recording is never held in memory. Each is exactly `chunkS` seconds
 * but the last, with no gap or overlap. When stretches follow on from each other, their chunks are those of
 * the whole if a chunk is a whole number of samples and each stretch but the last a whole number of chunks. Leaving the loop early deletes the decoded audio.
 */
export async function* audioChunks(
  source: MediaSource,
  options: DecodeAudioOptions & { chunkS: number },
): AsyncGenerator<AudioSamples> {
  const { chunkS, sampleRate } = options;
  checkPositive(chunkS, "chunkS");
  const size = Math.max(1, Math.round(chunkS * sampleRate));
  let chunk = new Float32Array(size);
  let filled = 0;
  let sent = 0;
  // Read before the options are checked, but used only for samples that come after that.
  const [start] = sampleRange(options);
  for await (let piece of decoded(source, options)) {
    while (piece.length > 0) {
      const part = piece.subarray(0, size - filled);
      chunk.set(part, filled);
      filled += part.length;
      piece = piece.subarray(part.length);
      if (filled < size) continue;
      yield { samples: chunk, sampleRate, startS: (start + sent) / sampleRate };
      sent += size;
      chunk = new Float32Array(size);
      filled = 0;
    }
  }
  if (filled > 0) {
    yield { samples: chunk.slice(0, filled), sampleRate, startS: (start + sent) / sampleRate };
  }
}

/** The settings of `videoFrames` in effect; throws `invalid_input` for one out of range. */
export function frameSettings(
  options: Omit<VideoFrameOptions, keyof MediaOptions | keyof StretchOptions>,
) {
  const { sceneThreshold = 0.4, everyS = 10, maxWidth = 512, mediaType = "image/png" } = options;
  const { maxBytes = DEFAULT_MAX_BYTES } = options;
  if (!(sceneThreshold > 0 && sceneThreshold < 1)) {
    throw invalid(
      `sceneThreshold must be above 0 and below 1, got ${String(sceneThreshold)}`,
      "sceneThreshold",
    );
  }
  checkPositive(everyS, "everyS");
  checkPositiveInteger(maxWidth, "maxWidth");
  checkPositiveInteger(maxBytes, "maxBytes");
  if (mediaType !== "image/png" && mediaType !== "image/jpeg") {
    throw invalid("mediaType must be image/png or image/jpeg", "mediaType");
  }
  return { sceneThreshold, everyS, maxWidth, mediaType, maxBytes };
}

/**
 * The frames that open a shot, and one at least every `everyS` seconds. None for a file whose only
 * picture is cover art. A stretch has the frames that start in it. Leaving the loop early deletes the frames not read.
 */
export async function* videoFrames(
  source: MediaSource,
  options: VideoFrameOptions = {},
): AsyncGenerator<VideoFrame> {
  checkSource(source);
  const { sceneThreshold, everyS, maxWidth, mediaType, maxBytes } = frameSettings(options);
  checkStretch(options);
  const { startS: from = 0, maxS, onEnd } = options;
  if (runnerFrom(options) === undefined && (await plainWav(source).then(closed))) {
    onEnd?.();
    return;
  }
  const trim = [
    ...(from > 0 ? [`start=${seconds(from)}`] : []),
    ...(maxS === undefined ? [] : [`end=${seconds(from + maxS)}`]),
  ].join(":");
  const runner = needRunner(options);
  const png = mediaType === "image/png";
  const extension = png ? ".png" : ".jpg";
  yield* inOutputFolder(async function* (dir) {
    let path = "";
    const args = (
      { input, output }: { input: string; output: string },
      extra: readonly string[],
      colours = "",
    ) => {
      path = input;
      return [
        ...openInput(input),
        "-map",
        "0:V:0",
        "-vf",
        `select='gt(scene,${sceneThreshold})+isnan(prev_selected_t)+gte(t-prev_selected_t,${everyS})',showinfo,${trim && `trim=${trim},showinfo,`}scale='min(${maxWidth},iw)':-2${colours}`,
        "-fps_mode",
        "vfr",
        ...(png ? ["-c:v", "png"] : ["-c:v", "mjpeg", "-q:v", "3"]),
        "-f",
        "image2",
        // In this name FFmpeg takes `%` for the frame's number.
        `file:${join(output.replaceAll("%", "%%"), `frame-%09d${extension}`)}`,
        ...extra,
      ];
    };
    const run = (colours?: string) =>
      runOnTimeline(source, dir, "0:a:0", (extra) =>
        runJob(runner, source, options, dir, maxBytes, (paths) => args(paths, extra, colours)),
      );
    let result = await run();
    // FFmpeg takes the colours of a JPEG from the first frame, and fails for a stretch that has none.
    if (result.code !== 0 && trim && !png && !noStream(result.stderr)) {
      await emptyFolder(dir);
      result = await run(",format=yuvj420p|yuvj422p|yuvj444p");
    }
    const stderr = withoutPath(result, path);
    if (result.code !== 0) {
      if (noStream(stderr)) {
        onEnd?.();
        return;
      }
      throw decodeFailed(`FFmpeg could not decode the video: ${logTail(stderr)}`, {
        exitCode: result.code,
      });
    }
    // The first filter reports every frame chosen up to the one that ends the stretch, the second those in it.
    const reported = parseFrames(stderr);
    const chosen = reported.filter((f) => f.filter === reported[0]?.filter);
    const kept = trim ? reported.filter((f) => f.filter !== reported[0]?.filter) : chosen;
    const before = chosen.findIndex((f) => f.pts === kept[0]?.pts);
    const names = (await readdir(dir))
      .filter((n) => n.startsWith("frame-") && n.endsWith(extension))
      .sort();
    if (names.length !== kept.length) {
      throw decodeFailed(`FFmpeg wrote ${names.length} frames but gave ${kept.length} times`);
    }
    const next =
      before >= 0
        ? chosen[before + kept.length]
        : chosen.findLast((f) => maxS !== undefined && f.at >= from + maxS / 2);
    if (!next) onEnd?.();
    const { durationS } = parseProbe(stderr);
    let left = maxBytes;
    for (const [i, name] of names.entries()) {
      options.signal?.throwIfAborted();
      const image = await readOutput(join(dir, name), (size) => {
        left -= size;
        if (left >= 0) return;
        throw refuse("maxBytes", `The frames are larger than the limit of ${maxBytes} bytes`, {
          reason: "output_too_large",
        });
      });
      const startS = (kept[i] as { time: number }).time;
      const endS = Math.max(startS, (kept[i + 1] ?? next)?.time ?? durationS ?? startS);
      yield { startS, endS, image, mediaType };
    }
  });
}

/** All of a file that a run left. `check` gets its size before any of it is read. */
async function readOutput(path: string, check?: (size: number) => void): Promise<Uint8Array> {
  const file = await openOutput(path);
  try {
    check?.(file.size);
    return await file.read(0, file.size);
  } finally {
    await file.close();
  }
}

async function closed(wav: Awaited<ReturnType<typeof plainWav>>): Promise<boolean> {
  await wav?.file.close();
  return wav !== undefined;
}

/** Frames for each second of a cut part: models look at one or two. */
const PART_FPS = 2;

/**
 * One stretch of a video as a small MP4 whose time starts at 0: at most 1280 pixels wide, a few frames a second,
 * with the sound. FFmpeg's own MPEG-4 encoder serves a build that has no H.264.
 */
export async function videoPart(
  source: MediaSource,
  options: MediaOptions & { startS: number; endS: number; maxBytes: number },
): Promise<Uint8Array> {
  const { startS, endS, maxBytes } = options;
  const runner = needRunner(options);
  const cut = async (codec: readonly string[]) => {
    for await (const made of inOutputFolder(async function* (dir) {
      const file = join(dir, "part.mp4");
      const result = await runJob(runner, source, options, dir, maxBytes, ({ input, output }) => {
        const open = openInput(input);
        return [
          ...open.slice(0, -2),
          "-ss",
          String(startS),
          "-t",
          String(endS - startS),
          ...open.slice(-2),
          "-map",
          "0:V:0",
          "-map",
          "0:a:0?",
          "-vf",
          `fps=${PART_FPS},scale='trunc(min(1280,iw)/2)*2':-2,format=yuv420p`,
          "-c:v",
          ...codec,
          "-b:v",
          "250k",
          "-c:a",
          "aac",
          "-ac",
          "1",
          "-ar",
          "16000",
          "-b:a",
          "48k",
          "-map_metadata",
          "-1",
          "-movflags",
          "+faststart",
          `file:${join(output, "part.mp4")}`,
        ];
      });
      yield { result, bytes: result.code === 0 ? await readOutput(file) : undefined };
    })) {
      return made;
    }
    throw new Error("unreachable");
  };
  let stderr = "";
  for (const codec of [["libx264", "-preset", "veryfast"], ["mpeg4"]]) {
    const { result, bytes } = await cut(codec);
    if (bytes) return bytes;
    stderr = result.stderr;
    if (!/Unknown encoder/.test(stderr)) break;
  }
  if (noStream(stderr)) throw decodeFailed("The file has no moving picture");
  throw decodeFailed(`FFmpeg could not cut the video: ${logTail(stderr)}`);
}
