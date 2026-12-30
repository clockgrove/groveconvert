import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  type AudioSamples,
  audioChunks,
  decodeAudio,
  type VideoFrame,
  videoFrames,
} from "../../src/media.ts";
import { ffmpeg, mediaFolder, ownTemporaryFolder, skip, speech } from "../support/media.ts";

const { dir, make } = mediaFolder();
ownTemporaryFolder(dir);
const options = { ffmpeg, sampleRate: 16000 };
const picture = ["-f", "lavfi", "-i", "testsrc=s=640x360:d=11:r=10"];

async function all<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

/** A hash stands for the bytes: when large arrays differ, `assert` takes many gigabytes to say where. */
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sound = (c: AudioSamples) => [
  c.startS,
  c.samples.length,
  hash(new Uint8Array(c.samples.buffer, c.samples.byteOffset, c.samples.byteLength)),
];
const shown = (f: VideoFrame) => [f.startS, f.endS, f.mediaType, hash(f.image)];

/** What each stretch of `maxS` seconds gives, until one says that the recording ended. */
async function stretches<T>(
  maxS: number,
  read: (stretch: { startS: number; maxS: number; onEnd: () => void }) => AsyncIterable<T>,
): Promise<T[][]> {
  const parts: T[][] = [];
  for (let ended = false; !ended; ) {
    assert.ok(parts.length < 100, "no stretch was the last");
    const startS = parts.length * maxS;
    parts.push(await all(read({ startS, maxS, onEnd: () => (ended = true) })));
  }
  return parts;
}

/** Three seconds of stereo, then three of mono. */
function changingChannels(): string {
  const part = (name: string, channels: string, ...more: string[]) =>
    readFileSync(
      make(name, "-f", "lavfi", "-i", "sine=r=48000:d=3", "-ac", channels, "-c:a", "mp2", ...more),
    );
  const path = join(dir, "changing.ts");
  writeFileSync(
    path,
    Buffer.concat([part("one.ts", "2"), part("next.ts", "1", "-output_ts_offset", "3")]),
  );
  return path;
}

test("stretches of sound together are the whole", { skip }, async () => {
  const changing = changingChannels();
  const { samples } = await decodeAudio({ path: changing }, options);
  assert.ok(Math.abs(samples.length / 16000 - 6) < 0.1, `${samples.length} samples`);
  assert.ok(samples.subarray(4 * 16000, 5 * 16000).some((s) => Math.abs(s) > 0.05));
  const two = ["-i", speech, "-i", speech, "-filter_complex", "concat=n=2:v=0:a=1", "-ac", "2"];
  const files = [
    make("two.mp3", ...two, "-ar", "44100", "-q:a", "5"),
    make("two.m4a", ...two, "-ar", "48000", "-c:a", "aac"),
    make("two.flac", ...two, "-ar", "22050"),
    make("two.wav", ...two, "-ar", "44100"),
    make("two.ts", ...[...picture, "-itsoffset", "3", "-i", speech, "-c:a", "aac"]),
    changing,
  ];
  for (const path of files) {
    const whole = await all(audioChunks({ path }, { ...options, chunkS: 0.7 }));
    const parts = await stretches(3.5, (s) =>
      audioChunks({ path }, { ...options, ...s, chunkS: 0.7 }),
    );
    assert.equal(parts.length, Math.ceil(((whole.at(-1)?.startS as number) + 0.01) / 3.5), path);
    assert.deepEqual(parts.flat().map(sound), whole.map(sound), path);
  }
});

test("stretches of a video together have the frames of the whole", { skip }, async () => {
  const cuts = ["red", "testsrc", "blue", "testsrc2", "green"].flatMap((name, i) => {
    const from = name.startsWith("testsrc") ? `${name}=` : `color=${name}:`;
    return ["-f", "lavfi", "-i", `${from}s=320x180:r=25:d=${i + 1.3}`];
  });
  const path = make(
    "cuts.mp4",
    ...[...cuts, "-filter_complex", "concat=n=5", "-c:v", "mpeg4", "-g", "250", "-bf", "2"],
  );
  for (const mediaType of ["image/png", "image/jpeg"] as const) {
    const how = { ffmpeg, everyS: 2, mediaType };
    const whole = await all(videoFrames({ path }, how));
    assert.ok(whole.length >= 9);
    // The second length is shorter than the time between frames, so some stretches have none.
    for (const maxS of [4, 1.3]) {
      const parts = await stretches(maxS, (s) => videoFrames({ path }, { ...how, ...s }));
      assert.deepEqual(parts.flat().map(shown), whole.map(shown), `${mediaType}, ${maxS} s`);
      parts.forEach((part, i) => {
        for (const f of part) assert.ok(f.startS >= i * maxS - 0.001 && f.startS < (i + 1) * maxS);
      });
    }
  }
});
