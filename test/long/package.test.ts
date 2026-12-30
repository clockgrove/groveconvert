import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type CanonicalDocument, canonicalDocumentSchema } from "../../src/index.ts";
import { validate } from "../support/json-schema.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function pnpm(args: string[], cwd: string): void {
  const execPath = process.env.npm_execpath;
  assert.ok(execPath, "npm_execpath is not set: run this test with `pnpm test`");
  const script = /\.[cm]?js$/.test(execPath);
  execFileSync(script ? process.execPath : execPath, script ? [execPath, ...args] : args, {
    cwd,
    stdio: "pipe",
  });
}

function npmInstall(tarball: string, cwd: string, cache: string): void {
  const nodeDir = path.dirname(process.execPath);
  const npmCli = [
    path.join(nodeDir, "node_modules/npm/bin/npm-cli.js"),
    path.join(nodeDir, "../lib/node_modules/npm/bin/npm-cli.js"),
  ].find((candidate) => fs.existsSync(candidate));
  assert.ok(npmCli, `npm-cli.js not found next to ${process.execPath}`);
  execFileSync(
    process.execPath,
    // The package's own dependencies come from the registry; the fresh cache keeps the install from reusing
    // anything this machine already holds, and no install script runs.
    [
      npmCli,
      "install",
      tarball,
      "--omit=dev",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--cache",
      cache,
    ],
    { cwd, stdio: "pipe" },
  );
}

function listFiles(dir: string, prefix = ""): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = `${prefix}${entry.name}`;
    return entry.isDirectory() ? listFiles(path.join(dir, entry.name), `${rel}/`) : [rel];
  });
}

const sample: CanonicalDocument = {
  markdown: "# Report\n\nRevenue grew by **12%** in Q3.\n",
  metadata: { mediaType: "application/pdf", title: "Quarterly report", pageCount: 2 },
  anchors: [{ id: "a1", page: 2, bbox: [10, 20.5, 300, 400] }],
  segments: [{ start: 0, end: 8, anchors: ["a1"] }],
  assets: [
    {
      id: "img1",
      name: "chart.png",
      mediaType: "image/png",
      byteLength: 2048,
      sha256: "a".repeat(63) + "0",
    },
  ],
  warnings: [{ code: "ocr-skipped", message: "Image text was not extracted.", anchor: "a1" }],
  producer: { name: "converter", version: "1.2.3", converter: "local", leavesMachine: false },
};

test("the packed tarball installs with only dist, skills, LICENSE and README.md and validates a sample document", {
  timeout: 120_000,
}, (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "groveconvert-package-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  let tarball = process.env.GROVECONVERT_TARBALL;
  if (!tarball) {
    const packDir = path.join(scratch, "pack");
    fs.mkdirSync(packDir);
    pnpm(["pack", "--pack-destination", packDir], repoRoot);
    const packed = fs.readdirSync(packDir).filter((name) => name.endsWith(".tgz"));
    assert.equal(packed.length, 1, `expected exactly one tarball, found ${packed.join(", ")}`);
    tarball = path.join(packDir, packed[0] as string);
  }

  const project = path.join(scratch, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(
    path.join(project, "package.json"),
    JSON.stringify({ name: "tarball-check", private: true, type: "module" }),
  );
  npmInstall(path.resolve(tarball), project, path.join(scratch, "npm-cache"));

  const installed = fs.realpathSync(path.join(project, "node_modules/@clockgrove/groveconvert"));
  const source = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const manifest = JSON.parse(fs.readFileSync(path.join(installed, "package.json"), "utf8"));
  const ranges = Object.fromEntries(
    Object.keys(source.peerDependenciesMeta).map((name) => [
      name,
      `^${source.devDependencies[name]}`,
    ]),
  );
  assert.deepEqual(manifest.peerDependencies, ranges);
  assert.deepEqual(manifest.peerDependenciesMeta, source.peerDependenciesMeta);

  const files = listFiles(installed).sort();
  const allowed = new Set(["LICENSE", "README.md", "package.json"]);
  const unexpected = files.filter((file) => !allowed.has(file) && !/^(dist|skills)\//.test(file));
  assert.deepEqual(
    unexpected,
    [],
    "the tarball holds files outside dist, skills, LICENSE and README.md",
  );
  for (const required of [
    "LICENSE",
    "README.md",
    "dist/cli.js",
    "dist/index.js",
    "dist/index.d.ts",
    "skills/groveconvert/SKILL.md",
  ]) {
    assert.ok(files.includes(required), `${required} is missing from ${files.join(", ")}`);
  }

  const bin = path.join(project, "node_modules", ".bin", "groveconvert");
  fs.writeFileSync(path.join(project, "notes.txt"), "One line.\n");
  const converted = execFileSync(bin, ["notes.txt"], {
    cwd: project,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  assert.equal(converted, "One line.\n");

  fs.writeFileSync(
    path.join(project, "check.mjs"),
    'import { canonicalDocumentSchema } from "@clockgrove/groveconvert";\nprocess.stdout.write(JSON.stringify(canonicalDocumentSchema));\n',
  );
  const output = execFileSync(process.execPath, ["check.mjs"], { cwd: project, encoding: "utf8" });
  const schema: object = JSON.parse(output);

  assert.deepEqual(schema, JSON.parse(JSON.stringify(canonicalDocumentSchema)));
  assert.deepEqual(validate(schema, JSON.parse(JSON.stringify(sample))), []);
  const withExtra = { ...JSON.parse(JSON.stringify(sample)), unknownKey: true };
  assert.notDeepEqual(validate(schema, withExtra), []);
});
