import { spawn } from "node:child_process";
import { mkdtemp, readdir, lstat, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ConvertError, refuse } from "../errors.ts";

/** Media by path (never read into memory) or in memory. */
export type MediaSource = { path: string } | { bytes: Uint8Array };

/** One FFmpeg run. The runner decides which paths FFmpeg sees. */
export interface FfmpegJob {
  input: MediaSource;
  /** The arguments for the paths the runner chose. `output` is a folder. */
  args(paths: { input: string; output: string }): readonly string[];
  /** Host folder that receives what FFmpeg writes to `output`. */
  outputDir: string;
  /** Most bytes FFmpeg may write to `outputDir`. */
  maxOutputBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface FfmpegResult {
  code: number | null;
  stderr: string;
}

/**
 * Runs FFmpeg to its end. Rejects when it cannot start, times out, is aborted or passes
 * `maxOutputBytes`, and stops it then. What it throws reaches the caller of the media functions unchanged.
 */
export type FfmpegRunner = (job: FfmpegJob) => Promise<FfmpegResult>;

export interface MediaOptions {
  /** FFmpeg's path, or a runner. Neither: only WAV can be read. Never searched for. */
  ffmpeg?: string | FfmpegRunner;
  /** Time allowed for each FFmpeg run in milliseconds. Default 600000 (10 minutes). */
  timeoutMs?: number;
  signal?: AbortSignal;
}

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;

/** The last part of FFmpeg's log that is kept, enough for a line for each frame of a very long video. */
const STDERR_KEEP = 16 * 1024 * 1024;
const POLL_MS = 50;

/** The size of what is in a folder; what cannot be read, such as a file just removed, counts as nothing. */
async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  for (const name of await readdir(dir).catch(() => [])) {
    total += await lstat(join(dir, name)).then(
      (s) => s.size,
      () => 0,
    );
  }
  return total;
}

/**
 * Empty but for one setting. A static glibc build of FFmpeg crashes on every MPEG transport stream: reading
 * the stream's service name makes glibc load the host's character-set modules. Pointing it at a folder that
 * does not exist stops that; at worst a name in an old character set is not converted.
 */
const ffmpegEnv: NodeJS.ProcessEnv =
  process.platform === "linux" ? { GCONV_PATH: "/nonexistent" } : {};

/** The plain runner: a fixed argv, no shell and no environment of the caller's. */
export function ffmpegRunner(ffmpeg: string): FfmpegRunner {
  return async (job) => {
    const { signal, outputDir, maxOutputBytes, timeoutMs } = job;
    signal?.throwIfAborted();
    // FFmpeg has to seek: an MP4 may hold its index at the end, which a pipe cannot reach.
    const held = "path" in job.input ? undefined : await mkdtemp(join(tmpdir(), "groveconvert-"));
    try {
      let input: string;
      if ("path" in job.input) input = resolve(job.input.path);
      else {
        input = join(held as string, "input");
        await writeFile(input, job.input.bytes, { mode: 0o600 });
      }
      signal?.throwIfAborted();
      return await runToEnd(ffmpeg, [...job.args({ input, output: resolve(outputDir) })]);
    } finally {
      if (held) await rm(held, { recursive: true, force: true, maxRetries: 5 });
    }

    function runToEnd(command: string, args: string[]): Promise<FfmpegResult> {
      return new Promise((done, reject) => {
        const child = spawn(command, args, {
          stdio: ["ignore", "ignore", "pipe"],
          shell: false,
          windowsHide: true,
          env: ffmpegEnv,
        });
        const log: Buffer[] = [];
        let logged = 0;
        // The reason FFmpeg was stopped; it is reported once the process is gone.
        let stopped: { error: unknown } | undefined;
        const stop = (error: unknown) => {
          stopped ??= { error };
          child.kill("SIGKILL");
        };
        const tooMuch = () =>
          refuse("maxBytes", `FFmpeg wrote more than ${maxOutputBytes} bytes`, {
            reason: "output_too_large",
            maxOutputBytes,
          });
        const cancel = () => stop(signal?.reason);
        const timer = setTimeout(
          () => stop(refuse("timeoutMs", `FFmpeg took longer than ${timeoutMs} ms`)),
          timeoutMs,
        );
        let polling = false;
        const watch = setInterval(() => {
          if (polling) return;
          polling = true;
          void folderBytes(outputDir).then((bytes) => {
            polling = false;
            if (bytes > maxOutputBytes) stop(tooMuch());
          });
        }, POLL_MS);
        const clear = () => {
          clearTimeout(timer);
          clearInterval(watch);
          signal?.removeEventListener("abort", cancel);
        };
        signal?.addEventListener("abort", cancel, { once: true });
        child.stderr.on("data", (c: Buffer) => {
          log.push(c);
          logged += c.length;
          while (log.length > 1 && logged - (log[0] as Buffer).length >= STDERR_KEEP) {
            logged -= (log.shift() as Buffer).length;
          }
        });
        child.on("error", (cause) => {
          // `kill` can fail too; only a process that never started ends here.
          if (child.pid !== undefined) return;
          clear();
          reject(
            new ConvertError(
              "unavailable",
              `FFmpeg could not be started: ${cause.message}`,
              { reason: "ffmpeg_not_started" },
              { cause },
            ),
          );
        });
        child.on("close", (code) => {
          clear();
          if (stopped) return reject(stopped.error);
          void folderBytes(outputDir).then((bytes) => {
            if (bytes > maxOutputBytes) reject(tooMuch());
            else done({ code, stderr: Buffer.concat(log).toString("utf8") });
          });
        });
      });
    }
  };
}

export function checkSource(source: MediaSource): void {
  const s = source as { path?: unknown; bytes?: unknown } | null | undefined;
  if (typeof s?.path === "string" ? s.path !== "" : s?.bytes instanceof Uint8Array) return;
  throw new TypeError("source must be { path } or { bytes }");
}

export function runnerFrom(options: MediaOptions): FfmpegRunner | undefined {
  const { ffmpeg } = options;
  if (ffmpeg === undefined || typeof ffmpeg === "function") return ffmpeg;
  if (typeof ffmpeg === "string" && ffmpeg !== "") return ffmpegRunner(ffmpeg);
  throw new TypeError("ffmpeg must be a path or a function");
}

export function needRunner(options: MediaOptions): FfmpegRunner {
  const runner = runnerFrom(options);
  if (runner) return runner;
  throw new ConvertError(
    "unavailable",
    "This file needs FFmpeg: only plain WAV is read without it. Pass its path as `ffmpeg`",
    { reason: "ffmpeg_missing" },
  );
}

export function decodeFailed(message: string, details: Record<string, unknown> = {}): ConvertError {
  return new ConvertError("convert_failed", message, { reason: "decode_failed", ...details });
}

/**
 * The containers FFmpeg may open. Without this a file could be a playlist that has FFmpeg read other
 * files (HLS, DASH, concat), or a script of drawing commands.
 */
const formats = [
  "mov,mp4,m4a,3gp,3g2,mj2",
  "matroska,webm",
  "aac,ac3,aiff,amr,amrnb,amrwb,ape,asf,au,avi,caf,dsf,eac3,flac,flv,loas",
  "m4v,mjpeg,mp3,mpc,mpc8,mpeg,mpegts,mpegvideo,mxf,ogg,rm,tta,w64,wav,wv",
].join(",");

/** Arguments that open the input and nothing else. */
export function openInput(input: string, level: "info" | "error" = "info"): string[] {
  return [
    "-nostdin",
    "-hide_banner",
    "-nostats",
    "-loglevel",
    level,
    "-protocol_whitelist",
    "file",
    "-format_whitelist",
    formats,
    "-i",
    `file:${input}`,
  ];
}

export const logTail = (stderr: string): string => stderr.slice(-4096).trim();

/** Runs `use` with a new folder for FFmpeg's output, and deletes the folder after. */
export async function* inOutputFolder<T>(
  use: (dir: string) => AsyncGenerator<T>,
): AsyncGenerator<T> {
  const dir = await mkdtemp(join(tmpdir(), "groveconvert-"));
  try {
    yield* use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

export async function runJob(
  runner: FfmpegRunner,
  input: MediaSource,
  options: MediaOptions,
  outputDir: string,
  maxOutputBytes: number,
  args: FfmpegJob["args"],
): Promise<FfmpegResult> {
  options.signal?.throwIfAborted();
  return runner({
    input,
    args,
    outputDir,
    maxOutputBytes,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    ...(options.signal ? { signal: options.signal } : {}),
  });
}
