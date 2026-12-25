import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { available } from "../src/index.ts";
import { ffmpeg, skip, speech } from "./support/media.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => fs.readFileSync(path.join(repoRoot, file), "utf8");
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
  name: string;
  version: string;
  devDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
};
const trap = pathToFileURL(path.join(repoRoot, "test", "support", "no-network.ts")).href;

interface Block {
  lang: string;
  body: string;
  /** The file name in the closest "Save ... as `name`" sentence before the block. */
  saveAs: string | undefined;
}

function fencedBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  let saveAs: string | undefined;
  let open:
    | { fence: string; lang: string; lines: string[]; saveAs: string | undefined }
    | undefined;
  for (const line of markdown.split("\n")) {
    if (open) {
      if (line.trim() === open.fence) {
        blocks.push({ lang: open.lang, body: `${open.lines.join("\n")}\n`, saveAs: open.saveAs });
        open = undefined;
      } else {
        open.lines.push(line);
      }
      continue;
    }
    const start = /^(`{3,})(\S*)\s*$/.exec(line);
    if (start) {
      open = { fence: start[1] as string, lang: start[2] as string, lines: [], saveAs };
      continue;
    }
    saveAs = /\bSave (?:this|the input|the script) as `([^`]+)`/.exec(line)?.[1] ?? saveAs;
  }
  assert.equal(open, undefined, "a code fence is not closed");
  return blocks;
}

const blocks = fencedBlocks(read("README.md"));
const servicePages = fs
  .readdirSync(path.join(repoRoot, "docs/hosted"))
  .map((f) => `docs/hosted/${f}`);
const hosted = ["docs/hosted.md", ...servicePages].flatMap((file) => fencedBlocks(read(file)));
/** The recipes that show what they print: their scripts, and the output. */
const recipes = fencedBlocks(read("docs/recipes.md")).filter(
  (b) =>
    ["photo.mjs", "transcript.mjs", "figures.mjs", "chunks.mjs", "tokens.mjs"].includes(
      b.saveAs ?? "",
    ) &&
    (b.lang === "js"
      ? b.body.includes('from "@clockgrove/groveconvert"')
      : b.lang === "console" && b.body.startsWith(`$ node ${b.saveAs}`)),
);
/** The samples that print something, wherever they are shown. */
const samples = [
  ...blocks,
  ...hosted,
  ...fencedBlocks(read("docs/api.md")),
  ...fencedBlocks(read("docs/media.md")),
  ...fencedBlocks(read("docs/capture.md")),
  ...recipes,
];
/** The samples that load a speech model run where one is installed, as in the release suite. */
const models = process.env.GROVECONVERT_TEST_MODELS;
const needsModel = (command: string) => /^node (?:transcribe|subtitles)\.mjs /.test(command);

// Every fenced block in the README is claimed here. Add a sample to the README and this list must
// change with it, so no sample goes untested.
const claimed = [
  "sh", // the command, on a PDF, an image and captions
  "js", // convert.mjs
  "json", // the MCP configuration
  "sh", // a speech model's package, FFmpeg and a recording
  "js", // transcribe.mjs
  "console", // its transcript
  "js", // subtitles.mjs
  "console", // the same as SRT
  "sh", // npm install, and the downloads: the install itself is run by install-size.test.ts
  "sh", // npm install libheif-js, the HEIC decoder
  "js", // find.mjs
  "console", // on a workbook
  "console", // on a scan
  "sh", // --json
  "json", // what --json prints
  "js", // a page by its address
  "sh", // npm install context.dev, and its key
  "js", // compare.mjs
];

test("links between the README and the docs lead to a file and a heading that exist", () => {
  const docs = fs.readdirSync(path.join(repoRoot, "docs"), { recursive: true, encoding: "utf8" });
  for (const file of ["README.md", ...docs.map((f) => path.join("docs", f))]) {
    if (!file.endsWith(".md")) continue;
    const text = read(file).replace(/^```[\s\S]*?^```$/gm, "");
    for (const [, link] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https?:/.test(link as string)) continue;
      const [target, hash] = (link as string).split("#");
      const to = target ? path.join(path.dirname(file), target) : file;
      assert.ok(fs.existsSync(path.join(repoRoot, to)), `${file}: ${link}`);
      if (hash === undefined) continue;
      const slugs = [...read(to).matchAll(/^#+ (.+)$/gm)].map((m) =>
        (m[1] as string)
          .toLowerCase()
          .replace(/[^\p{L}\p{N}_\- ]/gu, "")
          .replaceAll(" ", "-"),
      );
      assert.ok(slugs.includes(hash), `${file}: ${link}`);
    }
  }
});

test("every code block in the README is claimed by this test", () => {
  assert.deepEqual(
    blocks.map((b) => b.lang),
    claimed,
  );
});

/** The lines of the sh blocks, without their comments. */
const shellLines = [...blocks, ...hosted, ...fencedBlocks(read("docs/media.md"))]
  .filter((b) => b.lang === "sh")
  .flatMap((b) => b.body.split("\n"))
  .map((line) => line.replace(/\s+#.*$/, "").trim())
  .filter((line) => line !== "");

const raw = "https://raw.githubusercontent.com/clockgrove/groveconvert/main/";
/** The repository's copy of each file the samples download. */
const downloads = shellLines
  .filter((line) => line.startsWith("curl "))
  .map((line) => {
    const url = /^curl -fLO (\S+)$/.exec(line)?.[1];
    assert.ok(url !== undefined && url.startsWith(raw), line);
    return path.join(repoRoot, url.slice(raw.length));
  });

/** A file the detector takes for a WAV recording, and one it takes for an MP4 video. */
function writeRecordings(dir: string) {
  const wav = Buffer.alloc(44 + 8000, 128);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + 8000, 4);
  wav.write("WAVEfmt ", 8);
  wav.write("data", 36);
  fs.writeFileSync(path.join(dir, "call.wav"), wav);
  const mp4 = Buffer.alloc(32);
  mp4.writeUInt32BE(32, 0);
  mp4.write("ftypisom", 4);
  mp4.writeUInt32BE(0x200, 12);
  mp4.write("isomiso2mp41", 16);
  fs.writeFileSync(path.join(dir, "clip.mp4"), mp4);
}

/** The samples that send a recording to Azure Content Understanding get its canned reply instead. */
const azureReply = pathToFileURL(
  path.join(repoRoot, "test", "support", "azure-content-reply.ts"),
).href;
/** The sample that captures a page gets a recorded reply. */
const captureReply = pathToFileURL(path.join(repoRoot, "test", "support", "capture-reply.ts")).href;
/** The samples that transcribe with a hosted service get a recorded reply. */
const serviceReply = pathToFileURL(path.join(repoRoot, "test", "support", "service-reply.ts")).href;
const azureEnv = {
  AZURE_CU_ENDPOINT: "https://example.cognitiveservices.azure.com",
  AZURE_CU_KEY: "key",
};
const sendsRecording = (command: string) => /^node (?:transcript|video)\.mjs /.test(command);

/** Runs a command the way a reader would, with the network cut off. */
function runCommand(
  command: string,
  cwd: string,
  preload: string[] = [],
  key?: string,
  extraEnv: Record<string, string> = {},
) {
  const [program, ...rest] = command.split(" ");
  let argv = rest;
  if (program === "npx") {
    const args = rest[0] === "-y" ? rest.slice(1) : rest;
    assert.equal(args[0], rest[0] === "-y" ? pkg.name : "groveconvert", command);
    argv = [path.join(repoRoot, "src", "cli.ts"), ...args.slice(1)];
  } else {
    assert.equal(program, "node", command);
  }
  const env: NodeJS.ProcessEnv = { ...process.env, FFMPEG: ffmpeg };
  delete env.MISTRAL_API_KEY;
  delete env.OPENROUTER_API_KEY;
  Object.assign(env, extraEnv);
  if (key !== undefined) env.CONTEXT_API_KEY = key;
  const run = spawnSync(
    process.execPath,
    [...[trap, ...preload].flatMap((file) => ["--import", file]), ...argv],
    {
      cwd,
      env,
      encoding: "utf8",
    },
  );
  // Converting part of a file says so.
  const warned = command.includes("--pages") ? /^.*: pages_selected: .*\n$/ : /^$/;
  assert.match(run.stderr, warned, `${command} wrote to stderr`);
  assert.equal(run.status, 0, command);
  return run.stdout;
}

test("the JSON shown is what the command before it prints", () => {
  const [config, json] = blocks.filter((b) => b.lang === "json") as [Block, Block];
  const command = shellLines.find((line) => line === "npx groveconvert budget.xlsx --json");
  assert.ok(command);
  const printed = JSON.parse(
    runCommand(command, path.dirname(downloads.find((f) => f.endsWith("budget.xlsx")) ?? "")),
  );
  const shown = JSON.parse(json.body);
  // Each release writes its own version.
  shown.producer.version = printed.producer.version;
  assert.deepEqual(shown, printed);

  const { args } = JSON.parse(config.body).mcpServers.groveconvert;
  assert.deepEqual(args.slice(0, 4), ["-y", pkg.name, "mcp", "--root"]);
});

test("the commands and the code that open the README run", () => {
  const dir = fs.mkdtempSync(path.join(repoRoot, "test", ".readme-"));
  try {
    const pdf = path.join(repoRoot, "benchmark", "files", "invoices.pdf");
    fs.copyFileSync(pdf, path.join(dir, "report.pdf"));
    const scan = path.join(repoRoot, "benchmark", "files", "letter-scan.jpg");
    fs.copyFileSync(scan, path.join(dir, "scan.jpg"));
    const captions = path.join(repoRoot, "test", "fixtures", "captions", "talk.vtt");
    fs.copyFileSync(captions, path.join(dir, "talk.vtt"));
    const commands = shellLines.filter((line) => line.startsWith("npx -y "));
    assert.equal(commands.length, 6);
    for (const command of commands) assert.notEqual(runCommand(command, dir), "", command);
    const run = (file: string) => runCommand(commands.find((c) => c.includes(file)) ?? "", dir);
    assert.match(run("scan.jpg"), /^# Lease Renewal$/m);
    assert.match(run("talk.vtt"), /"cite":"00:00:01–00:01:08"/);

    const code = blocks.find((b) => b.saveAs === "convert.mjs");
    fs.writeFileSync(path.join(dir, "convert.mjs"), code?.body ?? "");
    assert.match(runCommand("node convert.mjs", dir), /^page 1 /m);

    const compare = blocks.find((b) => b.saveAs === "compare.mjs" && b.lang === "js");
    fs.writeFileSync(path.join(dir, "compare.mjs"), compare?.body ?? "");
    const reply = pathToFileURL(path.join(repoRoot, "test", "support", "context-reply.ts")).href;
    const both = runCommand("node compare.mjs", dir, [reply], "key");
    assert.match(both, /^liteparse@\d+ left the machine: false$/m);
    assert.match(both, /^context-dev@\d+ left the machine: true\n# Scanned invoice$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("npm install commands name this package and each peer at its tested minimum", async () => {
  const commands = shellLines.filter((line) => /^npm /.test(line));
  assert.ok(commands.length > 0);

  const named: string[] = [];
  for (const command of commands) {
    const words = command.split(/\s+/);
    assert.deepEqual(words.slice(0, 2), ["npm", "install"], command);
    for (const word of words.slice(2)) {
      assert.notEqual(word, "--save-exact", command);
      named.push(word);
      if (word === pkg.name) continue;
      const at = word.lastIndexOf("@");
      const [name, version] = [word.slice(0, at), word.slice(at + 1)];
      if (at > 0) {
        assert.equal(pkg.peerDependencies[name], `^${version}`, `${word} starts the peer range`);
      } else {
        assert.ok(pkg.devDependencies[word], `${word} is a dev dependency of this repository`);
      }
    }
  }
  assert.ok(named.includes(pkg.name));
  for (const peer of Object.keys(pkg.peerDependencies)) {
    assert.ok(
      named.includes(`${peer}@${pkg.devDependencies[peer]}`),
      `${peer} has an install command`,
    );
  }

  const { missing } = await available();
  for (const peer of missing) {
    assert.ok(commands.includes(peer.install), `the docs show "${peer.install}"`);
  }
});

/** A test picture with speech: docs/media.md takes frames from one of 8 seconds. */
const videoOf = (seconds: number) => [
  ...["-nostdin", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc=d=${seconds}:r=10`],
  ...["-i", speech, "-c:v", "mpeg4", "-c:a", "aac"],
];

test("every sample runs and prints what is shown", () => {
  const dir = fs.mkdtempSync(path.join(repoRoot, "test", ".readme-"));
  try {
    for (const block of samples.filter((b) => b.lang === "js" && b.saveAs)) {
      const file = path.join(dir, block.saveAs as string);
      if (!fs.existsSync(file)) fs.writeFileSync(file, block.body);
    }
    for (const file of downloads) fs.copyFileSync(file, path.join(dir, path.basename(file)));
    writeRecordings(dir);
    if (models) fs.symlinkSync(path.resolve(models), path.join(dir, "models"), "junction");

    const runs = samples.filter((b) => b.lang === "console");
    assert.equal(runs.length, 17);
    for (const block of runs) {
      const [first, ...output] = block.body.trimEnd().split("\n");
      const command = /^\$ (.+)$/.exec(first as string)?.[1];
      assert.ok(command, `a console block starts with "$ ": ${first}`);
      if (needsModel(command) && !models) continue;
      if (command.startsWith("node frames.mjs ")) {
        if (skip) continue;
        execFileSync(ffmpeg, [...videoOf(8), path.join(dir, "clip.mp4")]);
      }
      // The recorded reply is about a video of this length.
      if (command.startsWith("node watch.mjs ")) {
        if (skip) continue;
        execFileSync(ffmpeg, [...videoOf(22), path.join(dir, "review.mp4")]);
      }
      const printed = sendsRecording(command)
        ? runCommand(command, dir, [azureReply], undefined, azureEnv)
        : command.startsWith("node page.mjs ")
          ? runCommand(command, dir, [captureReply], "key")
          : /^node (?:cloud|my-scribe)\.mjs /.test(command)
            ? runCommand(command, dir, [serviceReply], undefined, { ELEVENLABS_API_KEY: "key" })
            : command.startsWith("node watch.mjs ")
              ? runCommand(command, dir, [serviceReply], undefined, { OPENROUTER_API_KEY: "key" })
              : runCommand(command, dir);
      assert.equal(printed.trimEnd(), output.join("\n"), command);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
