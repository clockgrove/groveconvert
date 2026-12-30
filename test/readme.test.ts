import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { available } from "../src/index.ts";
import {
  type Block,
  blocks,
  downloads,
  pkg,
  read,
  repoRoot,
  runCommand,
  shellLines,
} from "./support/readme.ts";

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
