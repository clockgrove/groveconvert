import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const skillsDir = path.join(repoRoot, "skills");
export const fixtures = path.join(repoRoot, "test", "fixtures");
export const trap = pathToFileURL(path.join(repoRoot, "test", "support", "no-network.ts")).href;
export const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
  devDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
};

export const names = fs.readdirSync(skillsDir).sort();
export const files = names.flatMap((name) =>
  fs
    .readdirSync(path.join(skillsDir, name), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".md"))
    .map((file) => path.join(skillsDir, name, file)),
);
export const read = (file: string): string =>
  fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
export const everything = files.map(read).join("\n");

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

export let dir: string;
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

export function run(name: string, args: string[] = []): { stdout: string; stderr: string } {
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
