import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";
import { type CanonicalDocument, convert, defaultLimits, errorCodes } from "../src/index.ts";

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

test("links between skill files resolve, and stay inside the skill", () => {
  const slug = (heading: string) =>
    heading
      .toLowerCase()
      .replace(/[^\w\- ]/g, "")
      .replaceAll(" ", "-");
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

test("the hosted examples construct their converters and send nothing without a key", async () => {
  const { stderr } = run("hosted.mjs");
  assert.match(stderr, /1 pages, 1 requests, cost \$/);
  assert.match(stderr, /credential_missing/);
  const services = [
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

test("the chunker keeps every character, its offsets, its sources and the size limit", async () => {
  const { chunk, cite } = await import(pathToFileURL(path.join(dir, "chunk.mjs")).href);
  const { locate } = await import(pathToFileURL(path.join(dir, "locate.mjs")).href);
  const inputs = [
    "email/note.eml",
    "html/report.html",
    "pdf/report.pdf",
    "xlsx/budget.xlsx",
    "office/update.pptx",
  ];
  for (const file of inputs) {
    const doc = await convert(fs.readFileSync(path.join(fixtures, file)), { name: file });
    for (const max of [10, 40, 2000]) {
      const at = (d: CanonicalDocument, p: number[]): CanonicalDocument =>
        p.reduce((parent, i) => parent.children?.[i] as CanonicalDocument, d);
      const seen = new Map<string, { start: number; end: number }[]>();
      for (const c of chunk(doc, max)) {
        const from = at(doc, c.path);
        assert.equal(c.text, from.markdown.slice(c.start, c.end));
        assert.ok(c.text.length <= max, `${file}: ${c.text.length} > ${max}`);
        for (const a of c.anchors) assert.ok(from.anchors.some((b) => b.id === a.id));
        if (c.anchors.length > 0) assert.ok(cite(c.anchors));
        const places = c.anchors.map((a: Record<string, unknown>) => a.page ?? a.slide ?? a.sheet);
        assert.ok(new Set(places).size <= 1, `${file}: a chunk stays on one page or sheet`);
        for (const a of locate(from, c.start)) {
          assert.ok(c.anchors.some((b: { id: string }) => b.id === a.id));
        }
        const key = c.path.join();
        seen.set(key, [...(seen.get(key) ?? []), c]);
      }
      assert.equal(
        seen.size,
        1 + (doc.children?.length ?? 0),
        `${file}: every document is chunked`,
      );
      for (const [key, ranges] of seen) {
        const { markdown } = at(doc, key === "" ? [] : key.split(",").map(Number));
        let end = 0;
        for (const r of [...ranges, { start: markdown.length, end: markdown.length }]) {
          assert.ok(r.start >= end, "chunks do not overlap");
          assert.equal(markdown.slice(end, r.start).trim(), "", "no text is lost");
          end = r.end;
        }
      }
    }
  }
  const cues = [
    { id: "a1", startS: 3725.5, endS: 3730 },
    { id: "a2", startS: 3731, endS: 3740 },
  ];
  assert.equal(cite(cues), "01:02:05–01:02:20");
});

test("the chunker cites the rows a chunk of a sheet holds, and gives it the header", async () => {
  const { chunk } = await import(pathToFileURL(path.join(dir, "chunk.mjs")).href);
  const lines = Array.from({ length: 150 }, (_, i) => `Region ${i + 2},${i * 13}`);
  const csv = new TextEncoder().encode(["Region,Revenue", ...lines].join("\n"));
  const chunks = chunk(await convert(csv, { name: "sales.csv" }), 800);
  assert.ok(chunks.length > 3);
  let next = 1;
  for (const c of chunks) {
    const [, from, to] = /^A(\d+):B(\d+)$/.exec(c.anchors[0].range) ?? [];
    assert.equal(Number(from), next, "the ranges follow on from each other");
    next = Number(to) + 1;
    const rows = [...c.text.matchAll(/Region (\d+)/g)].map((m) => Number(m[1]));
    assert.equal(rows[0], Math.max(2, Number(from)));
    assert.equal(rows.at(-1), Number(to));
    if (Number(from) === 1) assert.equal(c.header, undefined);
    else assert.match(c.header, /^\| Region +\| Revenue \|$/);
  }
  assert.equal(next, 152);

  const xlsx = fs.readFileSync(path.join(fixtures, "xlsx", "budget.xlsx"));
  const doc = await convert(xlsx, { name: "budget.xlsx" });
  const food = chunk(doc, 60).find((c: { text: string }) => c.text.includes("Food"));
  assert.equal(food.anchors[0].range, "B4:E4");

  // Rows that do not match the range one to one keep the whole range.
  const anchors = doc.anchors.map((a) => ("sheet" in a ? { ...a, range: "A1:Z99" } : a));
  for (const c of chunk({ ...doc, anchors }, 60)) assert.equal(c.anchors[0].range, "A1:Z99");
});
