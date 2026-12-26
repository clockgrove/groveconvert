import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";
import { convert, defaultLimits, errorCodes } from "../src/index.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skillsDir = path.join(repoRoot, "skills");
const fixtures = path.join(repoRoot, "test", "fixtures");
const trap = pathToFileURL(path.join(repoRoot, "test", "support", "no-network.ts")).href;
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
  devDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
};

const names = fs.readdirSync(skillsDir).sort();
const files = names.flatMap((name) =>
  fs
    .readdirSync(path.join(skillsDir, name), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".md"))
    .map((file) => path.join(skillsDir, name, file)),
);
const read = (file: string): string => fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const everything = files.map(read).join("\n");

/** Each js example, by the file name in its first line. */
const examples = new Map<string, string>();
for (const file of files) {
  for (const [, body] of read(file).matchAll(/^```js\n([\s\S]*?)^```$/gm)) {
    const name = /^\/\/ ([\w-]+\.mjs)\n/.exec(body as string)?.[1];
    assert.ok(name, `a js example in ${path.relative(repoRoot, file)} starts with its file name`);
    assert.ok(!examples.has(name), `${name} is used once`);
    examples.set(name, body as string);
  }
}

let dir: string;
before(() => {
  dir = fs.mkdtempSync(path.join(repoRoot, "test", ".skills-"));
  for (const [name, body] of examples) fs.writeFileSync(path.join(dir, name), body);
  fs.copyFileSync(path.join(fixtures, "pdf", "report.pdf"), path.join(dir, "report.pdf"));
  fs.copyFileSync(path.join(fixtures, "pdf", "scanned.pdf"), path.join(dir, "scan.pdf"));
  fs.mkdirSync(path.join(dir, "docs", "sub"), { recursive: true });
  fs.copyFileSync(path.join(fixtures, "email", "note.eml"), path.join(dir, "docs/sub/note.eml"));
  fs.writeFileSync(path.join(dir, "docs", "old.doc"), "not a document");
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

function run(name: string, args: string[] = []): { stdout: string; stderr: string } {
  assert.ok(examples.has(name), `${name} is an example in a skill`);
  const env = { ...process.env };
  delete env.MISTRAL_API_KEY;
  delete env.CONTEXT_API_KEY;
  const r = spawnSync(process.execPath, ["--import", trap, name, ...args], {
    cwd: dir,
    env,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `${name}: ${r.stderr}`);
  assert.doesNotMatch(r.stderr, /NETWORK_ATTEMPT/);
  return r;
}

test("each skill has valid frontmatter and a body short enough to load whole", () => {
  for (const name of names) {
    const text = read(path.join(skillsDir, name, "SKILL.md"));
    const [, yaml, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
    const meta = parse(yaml as string) as Record<string, string>;
    assert.equal(meta.name, name, "the name is the folder's");
    assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(name.length <= 64);
    const description = meta.description as string;
    assert.ok(description.length <= 1024, `${name}: ${description.length} characters`);
    assert.match(description, /Use when/);
    assert.doesNotMatch(description, /[<>]/);
    assert.ok((body as string).split("\n").length < 500);
  }
});

const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\w\- ]/g, "")
    .replaceAll(" ", "-");

test("hosted service contents link every section in page order", () => {
  const page = read(path.join(skillsDir, "groveconvert-hosted", "references", "services.md"));
  const contents = page.split(/^## /m, 1)[0] as string;
  const links = contents.match(/^- \[.+\]\(#.+\)$/gm) ?? [];
  const expected = [...page.matchAll(/^## (.+)$/gm)].map(
    ([, heading]) => `- [${heading}](#${slug(heading as string)})`,
  );
  assert.deepEqual(links, expected);
});

test("links between skill files resolve, and stay inside the skill", () => {
  for (const file of files) {
    const skill = path.join(skillsDir, path.relative(skillsDir, file).split(path.sep)[0] as string);
    for (const [, link] of read(file).matchAll(/\]\(([^)]+)\)/g)) {
      if (/^https:/.test(link as string)) continue;
      const [target, hash] = (link as string).split("#");
      const to = target ? path.resolve(path.dirname(file), target) : file;
      assert.ok(to.startsWith(skill + path.sep) && fs.existsSync(to), `${file}: ${link}`);
      if (hash === undefined) continue;
      const slugs = [...read(to).matchAll(/^#+ (.+)$/gm)].map((m) => slug(m[1] as string));
      assert.ok(slugs.includes(hash), `${file}: ${link}`);
    }
  }
});

test("the skills cover every error code, warning code, limit and optional peer", () => {
  for (const code of errorCodes) assert.ok(everything.includes(`\`${code}\``), code);
  for (const limit of Object.keys(defaultLimits)) {
    assert.ok(everything.includes(`\`${limit}\``), limit);
  }
  const source = fs
    .readdirSync(path.join(repoRoot, "src"), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .map((file) => read(path.join(repoRoot, "src", file)))
    .join("\n");
  const codes = new Set([...source.matchAll(/code: "([a-z_]+)",?\s+message/g)].map((m) => m[1]));
  assert.ok(codes.size > 10);
  for (const code of codes) assert.ok(everything.includes(`\`${code}\``), code);
  for (const peer of Object.keys(pkg.peerDependencies)) {
    assert.ok(everything.includes(`${peer}@${pkg.devDependencies[peer]}`), peer);
  }
});

test("the local examples run and use no network", () => {
  assert.match(run("convert.mjs").stdout, /\w/);
  assert.match(run("index-file.mjs").stdout, /^page 1/m);
  assert.match(run("token-chunks.mjs").stdout, /^\d+ "/);
  run("save-assets.mjs");
  assert.ok(fs.readdirSync(path.join(dir, "assets")).length > 0);
  assert.match(run("csv-verbatim.mjs").stdout, /apple,1\.20[\s\S]*csv-verbatim@1/);

  assert.equal(
    run("csv-no-table.mjs").stdout,
    "item: apple; price: 1.20\n\nitem: pear; price: 0.95\n\n",
  );

  assert.match(run("convert-folder.mjs").stderr, /old\.doc: unsupported_media[\s\S]*1 failed/);
  const out = path.join("out", "sub", "note.eml.json");
  assert.ok(fs.existsSync(path.join(dir, out)));
  run("validate.mjs", [out]);
});

test("the transcription example says which model files are missing, and runs with them", () => {
  const models = process.env.GROVECONVERT_TEST_MODELS;
  if (!models) {
    // The network is cut off, so the first download fails.
    const r = spawnSync(process.execPath, ["--import", trap, "transcribe.mjs"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.match(r.stderr, /reason: 'download_failed'/);
    return;
  }
  fs.symlinkSync(path.resolve(models), path.join(dir, "models"), "junction");
  fs.copyFileSync(path.join(fixtures, "speech", "phoebe.wav"), path.join(dir, "talk.wav"));
  assert.match(run("transcribe.mjs").stdout, /^00:00:00–00:00:07 Well, I don't wish/);
});

test("the hosted examples construct their converters and send nothing without a key", async () => {
  const { stderr } = run("hosted.mjs");
  assert.match(stderr, /1 pages, 1 requests, cost \$/);
  assert.match(stderr, /credential_missing/);
  assert.match(run("capture.mjs").stderr, /credential_missing/);
  const services = [
    "elevenlabs",
    "assemblyai",
    "deepgram",
    "openrouter-media",
    "vercel-media",
    "cloudflare-media",
    "vision",
    "mistral",
    "reducto",
    "azure-layout",
    "azure-media",
    "google",
    "textract",
    "whole-document",
  ];
  for (const name of services) run(`${name}.mjs`);
});

test("the examples that wrap a service turn its reply into a document", () => {
  fs.writeFileSync(
    path.join(dir, "use-wrappers.mjs"),
    `import { readFile } from "node:fs/promises";
import { convert } from "@clockgrove/groveconvert";
import { transcriptionConverter } from "@clockgrove/groveconvert/media";
import { myParser } from "./my-parser.mjs";
import { myScribe } from "./my-scribe.mjs";
const scribe = transcriptionConverter({ transcriber: myScribe });
for (const [file, made] of [["report.pdf", myParser], ["talk.wav", scribe]]) {
  const doc = await convert(await readFile(file), { converters: [made], converter: made.id });
  console.log(JSON.stringify([doc.markdown, doc.anchors, doc.producer.leavesMachine]));
}`,
  );
  fs.copyFileSync(path.join(fixtures, "speech", "phoebe.wav"), path.join(dir, "talk.wav"));
  const reply = pathToFileURL(path.join(repoRoot, "test", "support", "service-reply.ts")).href;
  const r = spawnSync(process.execPath, ["--import", trap, "--import", reply, "use-wrappers.mjs"], {
    cwd: dir,
    env: { ...process.env, MY_PARSER_KEY: "key", ELEVENLABS_API_KEY: "key" },
    encoding: "utf8",
  });
  assert.equal(r.stderr, "");
  const [parsed, heard] = r.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(parsed, [
    "First \\* page.\n\nMore.\n\nSecond page.\n",
    [
      { id: "a1", page: 1 },
      { id: "a2", page: 2 },
    ],
    true,
  ]);
  assert.match(heard[0], /^"Well, I don't wish to see it anymore," observed Phoebe/);
  assert.deepEqual(heard[1], [
    { id: "a1", startS: 0.54, endS: 4.4 },
    { id: "a2", startS: 5.08, endS: 7.06 },
  ]);
});

test("locate finds the anchors that cover an offset", async () => {
  const { locate } = await import(pathToFileURL(path.join(dir, "locate.mjs")).href);
  const doc = await convert(fs.readFileSync(path.join(fixtures, "html", "report.html")), {
    name: "report.html",
  });
  const last = doc.segments.at(-1);
  assert.deepEqual(
    locate(doc, last?.start).map((a: { id: string }) => a.id),
    last?.anchors,
  );
  assert.deepEqual(locate(doc, doc.markdown.length), []);
});
