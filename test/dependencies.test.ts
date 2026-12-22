import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

type Manifest = {
  dependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  license?: string;
};

const readManifest = (url: URL): Manifest => JSON.parse(readFileSync(url, "utf8"));

const root = readManifest(new URL("../package.json", import.meta.url));
const dependencies = Object.entries(root.dependencies ?? {});
const allowedLicences = new Set([
  "MIT",
  "ISC",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "MIT-0",
  "0BSD",
]);
const installHooks = ["preinstall", "install", "postinstall"];

test("every runtime dependency is pinned to an exact version", () => {
  assert.ok(dependencies.length > 0);
  for (const [name, version] of dependencies) {
    assert.match(version, /^\d+\.\d+\.\d+$/, `${name} is not pinned: ${version}`);
  }
});

test("direct dependencies have no install scripts and an allowed licence", () => {
  for (const [name] of dependencies) {
    const manifest = readManifest(new URL(`../node_modules/${name}/package.json`, import.meta.url));
    for (const hook of installHooks) {
      assert.equal(manifest.scripts?.[hook], undefined, `${name} declares ${hook}`);
    }
    assert.ok(
      allowedLicences.has(String(manifest.license)),
      `${name} has licence ${String(manifest.license)}`,
    );
  }
});

test("LiteParse and its English OCR data are exact dependencies", () => {
  assert.equal(root.dependencies?.["@llamaindex/liteparse"], "2.26.0");
  assert.equal(root.dependencies?.["@tesseract.js-data/eng"], "1.0.0");
});

test("no dependency resolves katex, so an install of the package has none for npm audit to flag", () => {
  const lock = readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8");
  assert.doesNotMatch(lock, /^\s+'?katex@/m, "pnpm-lock.yaml resolves a katex package");
  assert.doesNotMatch(lock, /^\s+katex:/m, "pnpm-lock.yaml lists katex as a dependency");
  const workspace = readFileSync(new URL("../pnpm-workspace.yaml", import.meta.url), "utf8");
  assert.doesNotMatch(
    workspace,
    /^overrides:/m,
    "an override hides from this repo what an installer gets",
  );
});
