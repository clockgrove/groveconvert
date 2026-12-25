import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  type AudioSamples,
  audioChunks,
  decodeAudio,
  encodeWav,
  probeMedia,
  videoFrames,
} from "../../src/media.ts";
import { Resampler } from "../../src/media/resample.ts";
import { speech } from "../support/media.ts";

interface Wav {
  format?: number;
  channels?: number;
  rate?: number;
  bits: number;
  data: Uint8Array;
  size?: number;
  extensible?: boolean;
}
function wav({ format = 1, channels = 1, rate = 8000, bits, data, size, extensible }: Wav) {
  const fmt = Buffer.alloc(extensible ? 40 : 16);
  fmt.writeUInt16LE(extensible ? 0xfffe : format, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt16LE((channels * bits) / 8, 12);
  fmt.writeUInt16LE(bits, 14);
  if (extensible) fmt.writeUInt16LE(format, 24);
  const chunk = (id: string, body: Uint8Array, length = body.length) => {
    const head = Buffer.alloc(8);
    head.write(id);
    head.writeUInt32LE(length, 4);
    return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
  };
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("RIFF\0\0\0\0WAVE"),
      chunk("LIST", Buffer.from("odd")),
      chunk("fmt ", fmt),
      chunk("data", data, size),
    ]),
  );
}
const bytesOf = (a: Int16Array | Int32Array | Float32Array | Float64Array) =>
  new Uint8Array(a.buffer);
const near = (actual: Float32Array, expected: number[]) => {
  assert.equal(actual.length, expected.length);
  for (const [i, v] of expected.entries()) assert.ok(Math.abs((actual[i] as number) - v) < 1e-4);
};
const tone = (hz: number, rate: number, seconds: number) =>
  Float32Array.from({ length: rate * seconds }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate));
const power = (s: Float32Array) => Math.sqrt(s.reduce((sum, v) => sum + v * v, 0) / s.length);

test("every plain WAV sample format is read without FFmpeg", async () => {
  const cases: [Wav, number[]][] = [
    [{ bits: 8, data: Uint8Array.of(0, 128, 192) }, [-1, 0, 0.5]],
    [{ bits: 16, data: bytesOf(Int16Array.of(-32768, 0, 16384)) }, [-1, 0, 0.5]],
    [{ bits: 24, data: Uint8Array.of(0, 0, 0x80, 0, 0, 0, 0, 0, 0x40) }, [-1, 0, 0.5]],
    [{ bits: 32, data: bytesOf(Int32Array.of(-(2 ** 31), 0, 2 ** 30)) }, [-1, 0, 0.5]],
    [{ bits: 32, format: 3, data: bytesOf(Float32Array.of(-1, Number.NaN, 0.5)) }, [-1, 0, 0.5]],
    [{ bits: 64, format: 3, data: bytesOf(Float64Array.of(-1, 0, 0.5)) }, [-1, 0, 0.5]],
    [{ bits: 16, extensible: true, data: bytesOf(Int16Array.of(0, 16384)) }, [0, 0.5]],
    [{ bits: 16, channels: 2, data: bytesOf(Int16Array.of(16384, 0, 16384, -16384)) }, [0.25, 0]],
  ];
  for (const [shape, expected] of cases) {
    const { samples, sampleRate, startS } = await decodeAudio(
      { bytes: wav(shape) },
      { sampleRate: 8000 },
    );
    near(samples, expected);
    assert.deepEqual([sampleRate, startS], [8000, 0]);
  }
});

test("a WAV whose size was never filled in is read to its end", async () => {
  for (const size of [0, 0xffffffff, 1000]) {
    const bytes = wav({ bits: 16, data: bytesOf(new Int16Array(400)), size });
    assert.equal((await decodeAudio({ bytes }, { sampleRate: 8000 })).samples.length, 400);
    assert.equal((await probeMedia({ bytes })).durationS, 0.05);
  }
});

test("a WAV is probed exactly, by path and in memory", async () => {
  const expected = {
    durationS: 7.435,
    durationExact: true,
    audio: { codec: "pcm_s16le", sampleRate: 16000, channels: 1 },
  };
  assert.deepEqual(await probeMedia({ path: speech }), expected);
  assert.deepEqual(await probeMedia({ bytes: readFileSync(speech) }), expected);
});

test("a damaged WAV fails to decode, and a compressed one asks for FFmpeg", async () => {
  for (const bytes of [
    Buffer.from("RIFF\0\0\0\0WAVE"),
    wav({ bits: 16, channels: 0, data: new Uint8Array(4) }),
  ]) {
    await assert.rejects(decodeAudio({ bytes }, { sampleRate: 8000 }), {
      code: "convert_failed",
      details: { reason: "decode_failed" },
    });
  }
  await assert.rejects(
    decodeAudio({ bytes: wav({ format: 2, bits: 4, data: new Uint8Array(4) }) }, { sampleRate: 1 }),
    { code: "unavailable", details: { reason: "ffmpeg_missing" } },
  );
});

test("a WAV header is checked before decoding", async () => {
  for (const rate of [1, 39, 2_000_001, 0xffffffff]) {
    const bytes = wav({ rate, bits: 16, data: new Uint8Array(200) });
    const refused = { code: "convert_failed", message: new RegExp(`${rate} Hz`) };
    await assert.rejects(decodeAudio({ bytes }, { sampleRate: 16000 }), refused);
    await assert.rejects(probeMedia({ bytes }), refused);
  }
});

test("a WAV is resampled in steps, and a signal is heard between them", async () => {
  const samples = new Float32Array(60_000).fill(0.5);
  const bytes = encodeWav({ samples, sampleRate: 40 });
  const part = await decodeAudio({ bytes }, { sampleRate: 48000, maxS: 10 });
  assert.equal(part.samples.length, 480_000);
  near(part.samples.subarray(400_000, 400_002), [0.5, 0.5]);
  const all = { sampleRate: 48000, chunkS: 1, maxBytes: 2 ** 40, signal: AbortSignal.timeout(20) };
  await assert.rejects(
    async () => {
      for await (const c of audioChunks({ bytes }, all)) assert.equal(c.samples.length, 48000);
    },
    { name: "TimeoutError" },
  );
});

test("encodeWav writes what decodeAudio reads, and clips", async () => {
  const bytes = encodeWav({ samples: Float32Array.of(-2, -0.5, 0, 0.5, 2), sampleRate: 8000 });
  const { samples } = await decodeAudio({ bytes }, { sampleRate: 8000 });
  near(samples, [-1, -0.5, 0, 0.5, 32767 / 32768]);
});

test("chunks are exact, touch, and hold the same samples as the whole", async () => {
  const whole = await decodeAudio({ path: speech }, { sampleRate: 48000 });
  assert.equal(whole.samples.length, 356880);
  const joined: number[] = [];
  const starts: number[] = [];
  for await (const c of audioChunks({ path: speech }, { sampleRate: 48000, chunkS: 2 })) {
    starts.push(c.startS as number);
    joined.push(...c.samples);
    if (starts.length < 4) assert.equal(c.samples.length, 96000);
  }
  assert.deepEqual(starts, [0, 2, 4, 6]);
  assert.deepEqual(Float32Array.from(joined), whole.samples);
});

test("maxS stops early and maxBytes refuses", async () => {
  const lead = await decodeAudio({ path: speech }, { sampleRate: 16000, maxS: 1.5 });
  assert.equal(lead.samples.length, 24000);
  await assert.rejects(decodeAudio({ path: speech }, { sampleRate: 16000, maxBytes: 1000 }), {
    code: "input_refused",
    details: { limit: "maxBytes", reason: "output_too_large" },
  });
  const small = { sampleRate: 16000, maxBytes: 48000, maxS: 1.5 };
  assert.equal((await decodeAudio({ path: speech }, small)).samples.length, 24000);
});

test("no sample is lost between stretches where an edge falls between two samples", async () => {
  const at = (startS: number) =>
    decodeAudio({ path: speech }, { sampleRate: 11025, startS, maxS: 0.1 });
  const [one, next] = [await at(4), await at(41 * 0.1)];
  const first = (part: AudioSamples) => Math.round((part.startS ?? 0) * 11025);
  assert.equal(first(one) + one.samples.length, first(next));
});

test("resampling keeps what fits the new rate, drops what does not, and ignores the cuts", () => {
  const convert = (samples: Float32Array, from: number, to: number, cut = samples.length) => {
    const r = new Resampler(from, to);
    const out: number[] = [];
    for (let i = 0; i < samples.length; i += cut) out.push(...r.push(samples.subarray(i, i + cut)));
    out.push(...r.flush());
    return Float32Array.from(out);
  };
  for (const [from, to] of [
    [48000, 16000],
    [44100, 16000],
    [16000, 48000],
    [11025, 16000],
  ] as const) {
    const out = convert(tone(1000, from, 1), from, to);
    assert.equal(out.length, to);
    const expected = tone(1000, to, 1);
    const middle = out.subarray(500, to - 500).map((v, i) => v - (expected[i + 500] as number));
    assert.ok(power(middle) < 0.01, `${from} to ${to}: ${power(middle)}`);
    assert.deepEqual(convert(tone(1000, from, 1), from, to, 777), out);
  }
  // 12 kHz does not fit in 16 kHz, and would come back as a loud 4 kHz tone.
  assert.ok(power(convert(tone(12000, 48000, 1), 48000, 16000)) < 0.01);
});

test("a WAV has no frames, and bad options are named", async () => {
  for await (const _ of videoFrames({ path: speech })) assert.fail("no frame");
  const source = { path: speech };
  const bad: [Promise<unknown>, string][] = [
    [decodeAudio(source, { sampleRate: 0 }), "sampleRate"],
    [decodeAudio(source, { sampleRate: 16000, maxS: -1 }), "maxS"],
    [decodeAudio(source, { sampleRate: 16000, startS: -1 }), "startS"],
    [audioChunks(source, { sampleRate: 16000, chunkS: 0 }).next(), "chunkS"],
    [videoFrames(source, { startS: Number.NaN }).next(), "startS"],
    [videoFrames(source, { sceneThreshold: 1 }).next(), "sceneThreshold"],
    [videoFrames(source, { everyS: 0 }).next(), "everyS"],
    [videoFrames(source, { maxWidth: 1.5 }).next(), "maxWidth"],
  ];
  for (const [call, option] of bad) {
    await assert.rejects(call, { code: "invalid_input", details: { option } });
  }
  await assert.rejects(probeMedia({} as never), TypeError);
});
