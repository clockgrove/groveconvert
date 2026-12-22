import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { available, convert } from "../src/index.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readme = fs.readFileSync(path.join(repoRoot, "README.md"), "utf8");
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
  assert.equal(open, undefined, "README has an unclosed code fence");
  return blocks;
}

const blocks = fencedBlocks(readme);

// Every fenced block in the README is claimed here. Add a sample to the README and this list must
// change with it, so no sample goes untested.
const claimed = [
  "markdown", // the example: budget.xlsx as Markdown
  "json", // the example: the whole document
  "sh", // npm install: the default install itself is run by install-size.test.ts
  "markdown", // notes.md
  "js", // convert.mjs
  "console",
  "sh", // npm install ajv ajv-formats
  "js", // validate.mjs
  "console",
  "sh", // peers
  "js", // hosted.mjs
  "console",
  "js", // peers.mjs
  "console",
];

test("every code block in the README is claimed by this test", () => {
  assert.deepEqual(
    blocks.map((b) => b.lang),
    claimed,
  );
});

test("the example is what convert returns for its file", async () => {
  const [markdown, json] = blocks as [Block, Block];
  const file = path.join(repoRoot, "test", "fixtures", "xlsx", "budget.xlsx");
  const doc = await convert(fs.readFileSync(file), { name: "budget.xlsx" });
  assert.equal(markdown.body, doc.markdown);
  const shown = JSON.parse(json.body) as typeof doc;
  // Each release writes its own version.
  assert.deepEqual(
    { ...shown, producer: { ...shown.producer, version: doc.producer.version } },
    doc,
  );

  const [, word, offset] = /finds “(\w+)” at offset (\d+)/.exec(readme) ?? [];
  assert.equal(doc.markdown.indexOf(word as string), Number(offset));
});

test("npm install commands name this package and each peer at its tested minimum", async () => {
  const commands = blocks
    .filter((b) => b.lang === "sh")
    .flatMap((b) => b.body.split("\n"))
    .map((line) => line.replace(/\s+#.*$/, "").trim())
    .filter((line) => line !== "");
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
    assert.ok(commands.includes(peer.install), `README shows "${peer.install}"`);
  }
});

test("every sample runs and prints what the README shows", () => {
  const dir = fs.mkdtempSync(path.join(repoRoot, "test", ".readme-"));
  try {
    for (const block of blocks.slice(2)) {
      if (block.lang === "sh" || block.lang === "console") continue;
      assert.ok(block.saveAs, `a ${block.lang} block follows a "Save ... as" sentence`);
      fs.writeFileSync(path.join(dir, block.saveAs), block.body);
    }
    // The hosted sample reads a scanned PDF the reader supplies.
    fs.copyFileSync(
      path.join(repoRoot, "test", "fixtures", "pdf", "scanned.pdf"),
      path.join(dir, "scan.pdf"),
    );

    const runs = blocks.filter((b) => b.lang === "console");
    assert.equal(runs.length, 4);
    for (const block of runs) {
      const [command, ...output] = block.body.trimEnd().split("\n");
      const argv = /^\$ node (.+)$/.exec(command as string)?.[1]?.split(" ");
      assert.ok(argv, `console block starts with "$ node": ${command}`);
      const env = { ...process.env };
      delete env.MISTRAL_API_KEY;
      const run = spawnSync(process.execPath, ["--import", trap, ...argv], {
        cwd: dir,
        env,
        encoding: "utf8",
      });
      assert.equal(run.stderr, "", `${command} wrote to stderr`);
      assert.equal(run.status, 0, command);
      // The document shows the version it was written for; each release prints its own.
      const anyVersion = (text: string) => text.replace(/"version": "[^"]*"/, '"version": "<v>"');
      assert.equal(anyVersion(run.stdout), anyVersion(`${output.join("\n")}\n`), command);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
