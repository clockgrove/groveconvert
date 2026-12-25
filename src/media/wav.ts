import { constants } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { decodeFailed, type MediaSource } from "./ffmpeg.ts";

/** Mono samples from -1 to 1. */
export interface AudioSamples {
  samples: Float32Array;
  sampleRate: number;
  /** Where the first sample sits in the recording. Default 0. */
  startS?: number;
}

/** Reads parts of a file or of bytes in memory. */
export interface Reader {
  size: number;
  /** Up to `length` bytes at `at`; fewer at the end. */
  read(at: number, length: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

export async function openSource(source: MediaSource): Promise<Reader> {
  if ("bytes" in source) {
    const { bytes } = source;
    return {
      size: bytes.byteLength,
      read: async (at, length) => bytes.subarray(at, at + length),
      close: async () => {},
    };
  }
  return readerOf(await open(source.path, "r"));
}

/** Opens a file that a run left in its output folder. Anything but a regular file is a failed decode. */
export async function openOutput(path: string): Promise<Reader> {
  const refused = (cause?: unknown) =>
    decodeFailed("FFmpeg left no regular file", cause ? { cause: String(cause) } : {});
  // Windows has neither flag, so there this check stands alone.
  const found = await lstat(path).catch((e: unknown) => Promise.reject(refused(e)));
  if (!found.isFile()) throw refused();
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const file = await open(path, flags).catch((e: unknown) => Promise.reject(refused(e)));
  try {
    if (!(await file.stat()).isFile()) throw refused();
    return await readerOf(file);
  } catch (e) {
    await file.close();
    throw e;
  }
}

async function readerOf(file: FileHandle): Promise<Reader> {
  return {
    size: (await file.stat()).size,
    async read(at, length) {
      const out = new Uint8Array(length);
      let got = 0;
      while (got < length) {
        const { bytesRead } = await file.read(out, got, length - got, at + got);
        if (bytesRead === 0) break;
        got += bytesRead;
      }
      return out.subarray(0, got);
    },
    close: () => file.close(),
  };
}

const tag = (b: Uint8Array, at: number): string => String.fromCharCode(...b.subarray(at, at + 4));

export function isWav(head: Uint8Array): boolean {
  return head.length >= 12 && tag(head, 0) === "RIFF" && tag(head, 8) === "WAVE";
}

export interface WavFormat {
  codec: string;
  sampleRate: number;
  channels: number;
  bits: number;
  float: boolean;
  /** Where the samples start, and how many bytes of them the file holds. */
  dataStart: number;
  dataBytes: number;
}

/** Below the first, a rate holds no sound that can be heard; no recorder comes near the second. */
const RATES = [40, 2_000_000] as const;

/** A WAV's layout; undefined when it holds a compressed or unusual sample format, which FFmpeg may read. */
export async function readWavFormat(file: Reader): Promise<WavFormat | undefined> {
  let format: Omit<WavFormat, "dataStart" | "dataBytes"> | undefined;
  for (let at = 12; at + 8 <= file.size; ) {
    const head = await file.read(at, 8);
    if (head.length < 8) break;
    const size = new DataView(head.buffer, head.byteOffset).getUint32(4, true);
    const body = at + 8;
    if (tag(head, 0) === "fmt ") {
      const b = await file.read(body, Math.min(size, 40));
      if (b.length < 16) throw decodeFailed("The WAV fmt chunk is truncated");
      const view = new DataView(b.buffer, b.byteOffset, b.length);
      let kind = view.getUint16(0, true);
      if (kind === 0xfffe) {
        if (b.length < 26) throw decodeFailed("The WAV fmt chunk is truncated");
        kind = view.getUint16(24, true);
      }
      const channels = view.getUint16(2, true);
      const sampleRate = view.getUint32(4, true);
      const bits = view.getUint16(14, true);
      const float = kind === 3;
      if (kind !== 1 && !float) return undefined;
      if (!(float ? [32, 64] : [8, 16, 24, 32]).includes(bits)) return undefined;
      if (channels < 1 || sampleRate < 1) {
        throw decodeFailed("The WAV file has no channels or no sample rate");
      }
      if (sampleRate < RATES[0] || sampleRate > RATES[1]) {
        throw decodeFailed(`The WAV file gives ${sampleRate} Hz as its sample rate`);
      }
      const codec = `pcm_${float ? "f" : bits === 8 ? "u" : "s"}${bits}${bits === 8 ? "" : "le"}`;
      format = { codec, sampleRate, channels, bits, float };
    } else if (tag(head, 0) === "data") {
      if (!format) throw decodeFailed("The WAV data chunk comes before its fmt chunk");
      const left = file.size - body;
      // A recorder that was cut off, or that writes to a pipe, leaves the size at 0 or at its largest.
      const dataBytes = size === 0 || size > left ? left : size;
      return { ...format, dataStart: body, dataBytes };
    }
    at = body + size + (size % 2);
  }
  throw decodeFailed("The WAV file has no samples");
}

const READ_FRAMES = 1 << 16;
/** The most bytes read at once, unless one frame is larger. */
const READ_BYTES = 1 << 22;

/** The samples of a WAV, mixed to mono, in pieces. */
export async function* readWav(file: Reader, f: WavFormat): AsyncGenerator<Float32Array> {
  const width = f.bits / 8;
  const frame = width * f.channels;
  const total = Math.floor(f.dataBytes / frame);
  const most = Math.max(1, Math.min(READ_FRAMES, Math.floor(READ_BYTES / frame)));
  for (let done = 0; done < total; ) {
    const b = await file.read(f.dataStart + done * frame, Math.min(most, total - done) * frame);
    const frames = Math.floor(b.length / frame);
    if (frames === 0) return;
    const view = new DataView(b.buffer, b.byteOffset, b.length);
    const at = sampleReader(view, f);
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      for (let c = 0; c < f.channels; c++) sum += at(i * frame + c * width);
      // A float WAV may hold anything, NaN included.
      out[i] = Number.isFinite(sum) ? sum / f.channels : 0;
    }
    yield out;
    done += frames;
  }
}

function sampleReader(view: DataView, f: WavFormat): (at: number) => number {
  if (f.float) {
    return f.bits === 32 ? (at) => view.getFloat32(at, true) : (at) => view.getFloat64(at, true);
  }
  if (f.bits === 8) return (at) => (view.getUint8(at) - 128) / 128;
  if (f.bits === 16) return (at) => view.getInt16(at, true) / 32768;
  if (f.bits === 24) {
    return (at) => ((view.getInt8(at + 2) << 16) | view.getUint16(at, true)) / 0x800000;
  }
  return (at) => view.getInt32(at, true) / 2147483648;
}

/** The header of a 16-bit mono WAV of `count` samples. */
export function wavHeader(count: number, sampleRate: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44);
  const view = new DataView(out.buffer);
  const text = (at: number, s: string) => out.set(Buffer.from(s, "latin1"), at);
  text(0, "RIFF");
  view.setUint32(4, 36 + count * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, count * 2, true);
  return out;
}

/** Samples as a WAV holds them, in 16 bits. */
export function pcm16(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const view = new DataView(new ArrayBuffer(samples.length * 2));
  for (let i = 0; i < samples.length; i++) {
    const s = Math.round((samples[i] as number) * 32768);
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, s)), true);
  }
  return new Uint8Array(view.buffer);
}

/** A 16-bit mono WAV. */
export function encodeWav({ samples, sampleRate }: AudioSamples): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  out.set(wavHeader(samples.length, sampleRate));
  out.set(pcm16(samples), 44);
  return out;
}
