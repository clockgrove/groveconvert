import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ffmpeg } from "./media.ts";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const read = (file: string) => fs.readFileSync(path.join(repoRoot, file), "utf8");
export const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
  name: string;
  version: string;
  devDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
};
const trap = pathToFileURL(path.join(repoRoot, "test", "support", "no-network.ts")).href;

export interface Block {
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

export const blocks = fencedBlocks(read("README.md"));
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
export const samples = [
  ...blocks,
  ...hosted,
  ...fencedBlocks(read("docs/api.md")),
  ...fencedBlocks(read("docs/media.md")),
  ...fencedBlocks(read("docs/capture.md")),
  ...recipes,
];
/** The lines of the sh blocks, without their comments. */
export const shellLines = [...blocks, ...hosted, ...fencedBlocks(read("docs/media.md"))]
  .filter((b) => b.lang === "sh")
  .flatMap((b) => b.body.split("\n"))
  .map((line) => line.replace(/\s+#.*$/, "").trim())
  .filter((line) => line !== "");

const raw = "https://raw.githubusercontent.com/clockgrove/groveconvert/main/";
/** The repository's copy of each file the samples download. */
export const downloads = shellLines
  .filter((line) => line.startsWith("curl "))
  .map((line) => {
    const url = /^curl -fLO (\S+)$/.exec(line)?.[1];
    assert.ok(url !== undefined && url.startsWith(raw), line);
    return path.join(repoRoot, url.slice(raw.length));
  });

/** Runs a command the way a reader would, with the network cut off. */
export function runCommand(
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
