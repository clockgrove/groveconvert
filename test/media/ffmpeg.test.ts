import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { detectMediaType } from "../../src/index.ts";
import {
  type AudioSamples,
  audioChunks,
  decodeAudio,
  type FfmpegJob,
  type FfmpegRunner,
  ffmpegRunner,
  mediaHeadBytes,
  mediaKind,
  probeMedia,
  type VideoFrame,
  videoFrames,
} from "../../src/media.ts";
import { parseFrames, parseProbe, videoPart } from "../../src/media/decode.ts";
import {
  ffmpeg,
  mediaFolder,
  ownTemporaryFolder,
  skip,
  soundStartsAt,
  speech,
} from "../support/media.ts";

const { dir, make } = mediaFolder();
const leftovers = ownTemporaryFolder(dir);
const options = { ffmpeg, sampleRate: 16000 };
/** Checks an error's code and some of its details. */
const fails =
  (code: string, details: Record<string, unknown> = {}) =>
  (e: { code?: string; details?: Record<string, unknown> }) => {
    assert.equal(e.code, code, String(e));
    for (const [key, value] of Object.entries(details)) assert.equal(e.details?.[key], value);
    return true;
  };
const decodeFailed = fails("convert_failed", { reason: "decode_failed" });
const picture = ["-f", "lavfi", "-i", "testsrc=s=640x360:d=11:r=10"];

async function all<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}

test("sound and pictures keep their place in the file, in every container", { skip }, async () => {
  const late = make(
    "late.mkv",
    ...[...picture, "-itsoffset", "3", "-i", speech, "-c:v", "mpeg4", "-c:a", "aac"],
  );
  const types = {
    "late.mp4": "video/mp4",
    "late.mov": "video/quicktime",
    "late.ts": "video/mp2t",
    "late.avi": "video/x-msvideo",
  };
  for (const [name, type] of Object.entries(types)) {
    const how = {
      "late.ts": ["-c:v", "mpeg2video", "-r", "25", "-c:a", "copy"],
      // AVI has no timestamps: it stores the silence.
      "late.avi": ["-af", "aresample=async=1:first_pts=0"],
    }[name] ?? ["-c", "copy"];
    const path = make(name, "-i", late, ...how);
    const bytes = readFileSync(path);
    assert.equal(await detectMediaType(bytes, name), type);
    assert.equal(mediaKind(name, bytes.subarray(0, mediaHeadBytes)), "video");
    const { samples } = await decodeAudio({ path }, options);
    assert.ok(Math.abs(soundStartsAt(samples, 16000) - 3.56) < 0.15, name);
    const frames = await all(videoFrames({ path }, { ffmpeg }));
    assert.deepEqual(
      frames.map((f) => [Math.round(f.startS), Math.round(f.endS)]),
      [
        [0, 10],
        [10, 11],
      ],
      name,
    );
  }
  // A transport stream with no picture, and one whose picture cannot be decoded.
  for (const path of [
    make("alone.ts", "-i", speech, "-c:a", "aac"),
    make("unreadable.ts", "-i", late, "-c", "copy"),
  ]) {
    const { samples } = await decodeAudio({ path }, { ...options, maxS: 2 });
    assert.equal(samples.length, 32000);
  }
  const info = await probeMedia({ path: late }, { ffmpeg });
  assert.deepEqual(info.video, { codec: "mpeg4", width: 640, height: 360 });
  assert.deepEqual(info.audio, { codec: "aac", sampleRate: 16000, channels: 1 });
  assert.ok(info.durationExact && Math.abs((info.durationS as number) - 11) < 0.1);
});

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

test("a stretch says whether the recording ended", { skip }, async () => {
  const flac = make("exact.flac", "-f", "lavfi", "-i", "sine=r=16000:d=4");
  for (const path of [flac, make("exact.wav", "-i", flac)]) {
    for (const [startS, maxS, samples, end] of [
      [0, 3, 48000, false],
      [2, 2, 32000, true],
      [3, 5, 16000, true],
      [4, 2, 0, true],
      [9, 2, 0, true],
    ] as const) {
      let ended = false;
      const stretch = { ...options, startS, maxS, onEnd: () => (ended = true) };
      const part = await decodeAudio({ path }, { ...stretch, maxBytes: Math.max(2, samples * 2) });
      assert.deepEqual([part.startS, part.samples.length, ended], [startS, samples, end], path);
    }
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

test("an M4A with its index at the end is read from memory", { skip }, async () => {
  const bytes = readFileSync(make("end.m4a", "-i", speech, "-c:a", "aac"));
  assert.ok(bytes.indexOf("moov") > bytes.indexOf("mdat"));
  assert.equal(await detectMediaType(bytes), "audio/mp4");
  const { samples } = await decodeAudio({ bytes }, options);
  assert.ok(Math.abs(samples.length / 16000 - 7.435) < 0.1);
  await assert.rejects(decodeAudio({ bytes: bytes.subarray(0, 9000) }, options), decodeFailed);
});

test("cover art is no video, and a title cannot pass for FFmpeg's report", { skip }, async () => {
  const cover = make("cover.png", "-f", "lavfi", "-i", "color=red:s=300x300", "-frames:v", "1");
  const path = make(
    "cover.mp3",
    ...["-i", speech, "-i", cover, "-map", "0", "-map", "1", "-c:v", "png"],
    ...["-disposition:v", "attached_pic"],
    ...["-metadata", "title=x\n  Duration: 99:00:00.00,\n  Stream #0:9: Video: h264, 9x9"],
  );
  const info = await probeMedia({ path }, { ffmpeg });
  assert.equal(info.video, undefined);
  assert.ok((info.durationS as number) < 8);
  assert.deepEqual(await all(videoFrames({ path }, { ffmpeg })), []);
  assert.ok((await decodeAudio({ path }, options)).samples.length > 7 * 16000);
});

test("other audio types are detected and decoded", { skip }, async () => {
  for (const [name, type, codec] of [
    ["a.flac", "audio/flac", "flac"],
    ["a.aac", "audio/aac", "aac"],
    ["a.aiff", "audio/aiff", "pcm_s16be"],
    ["a.mka", "video/x-matroska", "flac"],
    ["a.wma", "audio/x-ms-wma", "wmav2"],
  ] as const) {
    const bytes = readFileSync(make(name, "-i", speech, "-c:a", codec));
    assert.equal(await detectMediaType(bytes, name), type);
    assert.equal(mediaKind(name, bytes.subarray(0, mediaHeadBytes)), "audio");
    assert.ok((await decodeAudio({ bytes }, options)).samples.length > 7 * 16000, name);
  }
});

test("a file with no sound says so, and a corrupt one fails", { skip }, async () => {
  const silent = make("silent.mp4", "-f", "lavfi", "-i", "testsrc=d=1", "-c:v", "mpeg4");
  await assert.rejects(
    decodeAudio({ path: silent }, options),
    fails("convert_failed", { reason: "no_audio" }),
  );
  const bytes = Buffer.from("not media at all ".repeat(500));
  await assert.rejects(decodeAudio({ bytes }, options), { code: "convert_failed" });
  await assert.rejects(probeMedia({ bytes }, { ffmpeg }), decodeFailed);
  await assert.rejects(all(videoFrames({ bytes }, { ffmpeg })), { code: "convert_failed" });
  await assert.rejects(probeMedia({ path: join(dir, "none.mp4") }, { ffmpeg }), { code: "ENOENT" });
});

test("a playlist cannot have FFmpeg read another file", { skip }, async () => {
  const lists = {
    "list.mp4": `ffconcat version 1.0\nfile '${speech}'\n`,
    "list.m3u8": `#EXTM3U\n#EXT-X-TARGETDURATION:9\n#EXTINF:9,\n${speech}\n#EXT-X-ENDLIST\n`,
  };
  for (const [name, text] of Object.entries(lists)) {
    writeFileSync(join(dir, name), text);
    await assert.rejects(decodeAudio({ path: join(dir, name) }, options), {
      code: "convert_failed",
    });
  }
});

test("a path that FFmpeg could take for an option or a pattern is only a path", {
  skip,
}, async () => {
  const flac = readFileSync(make("plain.flac", "-i", speech));
  const odd = join(dir, "100%d done, isn't it");
  mkdirSync(odd);
  const path = join(odd, "-i concat.flac");
  writeFileSync(path, flac);
  assert.ok((await decodeAudio({ path }, options)).samples.length > 7 * 16000);
});

test("frames take the width, type and total size asked for", { skip }, async () => {
  const path = make("frames.mp4", ...picture, "-c:v", "mpeg4");
  const some = { ffmpeg, everyS: 2, maxWidth: 100, mediaType: "image/jpeg" as const };
  const frames = await all(videoFrames({ path }, some));
  assert.ok(frames.length >= 5);
  for (const f of frames) {
    assert.deepEqual([...f.image.subarray(0, 3)], [0xff, 0xd8, 0xff]);
    assert.equal(f.mediaType, "image/jpeg");
  }
  await assert.rejects(
    all(videoFrames({ path }, { ...some, maxBytes: 3000 })),
    fails("input_refused", { limit: "maxBytes" }),
  );
});

test("leaving a loop early, a time limit and a cancel each stop FFmpeg and leave no files", {
  skip,
}, async () => {
  const path = make("stop.flac", "-i", speech);
  for await (const c of audioChunks({ path }, { ...options, chunkS: 1 })) {
    assert.equal(c.samples.length, 16000);
    break;
  }
  const endless = make("long.mp4", "-f", "lavfi", "-i", "testsrc=s=1280x720:d=12", "-c:v", "mpeg4");
  const slow = { ffmpeg, everyS: 0.01, mediaType: "image/png" as const };
  await assert.rejects(
    all(videoFrames({ path: endless }, { ...slow, timeoutMs: 150 })),
    fails("input_refused", { limit: "timeoutMs" }),
  );
  const reason = new Error("enough");
  const cancel = new AbortController();
  setTimeout(() => cancel.abort(reason), 150);
  const started = Date.now();
  await assert.rejects(
    all(videoFrames({ path: endless }, { ...slow, signal: cancel.signal })),
    reason,
  );
  assert.ok(Date.now() - started < 5000);
  assert.deepEqual(leftovers(), []);
});

test("without FFmpeg, and with one that does not start, the reason is given", async () => {
  const source = { bytes: Buffer.from("ID3\x04 not a WAV") };
  const missing = { code: "unavailable", details: { reason: "ffmpeg_missing" } };
  await assert.rejects(probeMedia(source), missing);
  await assert.rejects(decodeAudio(source, { sampleRate: 16000 }), missing);
  await assert.rejects(all(audioChunks(source, { sampleRate: 16000, chunkS: 1 })), missing);
  await assert.rejects(all(videoFrames(source)), missing);
  await assert.rejects(probeMedia(source, { ffmpeg: join(dir, "no-ffmpeg") }), {
    code: "unavailable",
    details: { reason: "ffmpeg_not_started" },
  });
});

/** Stands in for FFmpeg: records the job and writes what `act` gives. */
const fake =
  (jobs: { args: readonly string[]; job: FfmpegJob }[], act: (job: FfmpegJob) => void) =>
  async (job: FfmpegJob) => {
    jobs.push({ job, args: job.args({ input: "/in/x.mp4", output: "/out" }) });
    act(job);
    return { code: 0, stderr: "[Parsed_showinfo_1 @ 0x1] n:   0 pts:  0 pts_time:0.5 dur" };
  };

test("a runner of the caller's own chooses the paths and gets the limits", async () => {
  const jobs: { args: readonly string[]; job: FfmpegJob }[] = [];
  const run = fake(jobs, ({ outputDir }) =>
    writeFileSync(join(outputDir, "audio.pcm"), Buffer.from(Int16Array.of(0, 16384).buffer)),
  );
  const source = { bytes: Buffer.from("anything") };
  const { samples } = await decodeAudio(source, {
    ffmpeg: run,
    sampleRate: 16000,
    maxBytes: 99,
    timeoutMs: 1234,
  });
  assert.deepEqual([...samples], [0, 0.5]);
  const { args, job } = jobs[0] as (typeof jobs)[0];
  assert.equal(args[args.indexOf("-i") + 1], "file:/in/x.mp4");
  assert.ok(args.some((a) => a.replaceAll("\\", "/") === "file:/out/audio.pcm"));
  assert.equal(args[args.indexOf("-protocol_whitelist") + 1], "file");
  assert.doesNotMatch(args[args.indexOf("-format_whitelist") + 1] as string, /hls|concat|dash/);
  assert.deepEqual([job.input, job.maxOutputBytes, job.timeoutMs], [source, 99, 1234]);
});

test("a runner's own error reaches the caller unchanged", async () => {
  const error = new Error("the sandbox is full");
  const run: FfmpegRunner = async () => {
    throw error;
  };
  const source = { bytes: Buffer.from("anything") };
  const same = (e: unknown) => e === error;
  await assert.rejects(probeMedia(source, { ffmpeg: run }), same);
  await assert.rejects(decodeAudio(source, { ffmpeg: run, sampleRate: 1 }), same);
  await assert.rejects(all(videoFrames(source, { ffmpeg: run })), same);
});

test("links and other non-files that a run leaves behind are refused", {
  skip: process.platform === "win32" && "Windows needs a privilege to make links",
}, async () => {
  const source = { bytes: Buffer.from("anything") };
  const kinds = {
    link: (path: string) => symlinkSync(speech, path),
    pipe: (path: string) => execFileSync("mkfifo", [path]),
    folder: (path: string) => mkdirSync(path),
  };
  for (const leave of Object.values(kinds)) {
    const run = (name: string) => fake([], ({ outputDir }) => leave(join(outputDir, name)));
    const sound = { ffmpeg: run("audio.pcm"), sampleRate: 1 };
    await assert.rejects(decodeAudio(source, sound), decodeFailed);
    await assert.rejects(all(videoFrames(source, { ffmpeg: run("frame-1.png") })), decodeFailed);
    const part = { ffmpeg: run("part.mp4"), startS: 0, endS: 1, maxBytes: 99 };
    await assert.rejects(videoPart(source, part), decodeFailed);
    // The sound's format changes, so a second run would read what the first left.
    let runs = 0;
    const twice: FfmpegRunner = async ({ outputDir }) => {
      runs += 1;
      if (runs === 2) leave(join(outputDir, "even.mov"));
      return { code: 0, stderr: "[fc#0 @ 0x1] Reconfiguring filter graph" };
    };
    await assert.rejects(decodeAudio(source, { ffmpeg: twice, sampleRate: 1 }), decodeFailed);
    assert.equal(runs, 2);
  }
});

test("FFmpeg sees none of the caller's environment, and cannot load character-set modules", {
  skip: process.platform !== "linux" && "the crash this prevents is glibc's",
}, async () => {
  const script = join(dir, "env.sh");
  writeFileSync(script, "#!/bin/sh\n/usr/bin/env >&2\n", { mode: 0o755 });
  const outputDir = join(dir, "env");
  mkdirSync(outputDir);
  const { stderr } = await ffmpegRunner(script)({
    input: { path: speech },
    outputDir,
    maxOutputBytes: 1,
    timeoutMs: 10_000,
    args: () => [],
  });
  assert.match(stderr, /^GCONV_PATH=\/nonexistent$/m);
  assert.doesNotMatch(stderr, /^(?:HOME|USER)=/m);
});

test("a small transport stream with a service name is read", { skip }, async () => {
  const path = make(
    "named.ts",
    ...["-f", "lavfi", "-i", "color=size=64x64:duration=1", "-c:v", "mpeg2video"],
    ...["-metadata", "service_name=Café", "-f", "mpegts"],
  );
  assert.equal((await probeMedia({ path }, { ffmpeg })).video?.width, 64);
});

test("the plain runner stops FFmpeg once it has written too much", { skip }, async () => {
  const run = ffmpegRunner(ffmpeg);
  const outputDir = join(dir, "too-much");
  mkdirSync(outputDir);
  await assert.rejects(
    run({
      input: { path: speech },
      outputDir,
      maxOutputBytes: 1_000_000,
      timeoutMs: 60_000,
      args: ({ output }) => [
        ...["-nostdin", "-f", "lavfi", "-i", "anullsrc=r=48000", "-t", "36000"],
        ...["-f", "s16le", join(output, "silence.pcm")],
      ],
    }),
    fails("input_refused", { limit: "maxBytes" }),
  );
});

test("FFmpeg's report is read from its own lines only", () => {
  const report = [
    "Input #0, matroska,webm, from 'x':",
    "  Metadata:",
    "    title           : Duration: 01:00:00.00,",
    "                    :   Stream #0:0: Video: h264, 1x1",
    "  Duration: 00:01:02.50, start: 0.000000, bitrate: 1 kb/s",
    "  Stream #0:0(eng): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, progressive), 1280x720 [SAR 1:1 DAR 16:9], 25 fps",
    "  Stream #0:1[0x2](eng): Audio: ac3 (AC-3 / 0x332D4341), 48000 Hz, 5.1(side), fltp, 448 kb/s",
  ].join("\r\n");
  assert.deepEqual(parseProbe(report), {
    durationS: 62.5,
    durationExact: true,
    video: { codec: "h264", width: 1280, height: 720 },
    audio: { codec: "ac3", sampleRate: 48000, channels: 6 },
  });
  assert.deepEqual(parseProbe("  Duration: N/A, bitrate: N/A"), { durationExact: false });
  const guessed = `[mp3 @ 0x1] Estimating duration from bitrate, this may be inaccurate\n  Duration: 00:00:09.00, start`;
  assert.deepEqual(parseProbe(guessed), { durationS: 9, durationExact: false });
  const line = (t: string) => `[Parsed_showinfo_1 @ 0x5] n:   1 pts:  57600 pts_time:${t} dur`;
  const log = [line("4.5"), "n: 2 pts_time:9", line("1e-05"), line("-0.1")].join("\n");
  assert.deepEqual(
    parseFrames(log),
    [4.5, 0.00001, 0].map((time) => ({ filter: 1, pts: "57600", time, at: time })),
  );
  const base = "[Parsed_showinfo_1 @ 0x5] config in time_base: 1/12800, frame_rate: 25/1";
  assert.equal(parseFrames(`${base}\n${line("4")}`)[0]?.at, 4.5);
});
