import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const permissive = [
  "MIT",
  "ISC",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "MIT-0",
  "0BSD",
  "BlueOak-1.0.0",
  "Unlicense",
  "CC0-1.0",
];

function realOrNull(file: string): string | null {
  try {
    return fs.realpathSync(file);
  } catch {
    return null;
  }
}

function findScript(tool: string, relative: string[]): string {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, "node_modules", tool, ...relative),
    path.join(nodeDir, "..", "lib", "node_modules", tool, ...relative),
  ];
  if (tool === "npm" && process.env.npm_execpath?.endsWith("npm-cli.js")) {
    candidates.unshift(process.env.npm_execpath);
  }
  // A launcher on PATH is a symlink to the script (Unix) or an npm shim (tool.cmd on Windows) whose
  // package sits in node_modules beside it, or in ../lib/node_modules for a Unix prefix.
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    if (directory === "") continue;
    candidates.push(
      path.join(directory, tool),
      path.join(directory, "node_modules", tool, ...relative),
      path.join(directory, "..", "lib", "node_modules", tool, ...relative),
    );
  }
  for (const candidate of candidates) {
    const resolved = realOrNull(candidate);
    if (resolved?.endsWith(".js")) return resolved;
  }
  throw new Error(`cannot locate the ${tool} script; looked in:\n${candidates.join("\n")}`);
}

function run(tool: "npm" | "corepack", args: string[], cwd: string): string {
  const script =
    tool === "npm"
      ? findScript("npm", ["bin", "npm-cli.js"])
      : findScript("corepack", ["dist", "corepack.js"]);
  return execFileSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

interface Walked {
  bytes: number;
  files: string[];
  packages: string[];
}

function walk(directory: string, found: Walked): void {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      found.bytes += fs.lstatSync(full).size;
    } else if (entry.isDirectory()) {
      walk(full, found);
    } else {
      found.bytes += fs.lstatSync(full).size;
      found.files.push(full);
      if (entry.name === "package.json" && isPackageRoot(full))
        found.packages.push(path.dirname(full));
    }
  }
}

function isPackageRoot(manifest: string): boolean {
  const parts = path.dirname(manifest).split(path.sep);
  const name = parts.at(-1) ?? "";
  const parent = parts.at(-2) ?? "";
  if (parent === "node_modules") return true;
  return parent.startsWith("@") && parts.at(-3) === "node_modules" && name !== "";
}

function allowed(expression: string): boolean {
  assert.doesNotMatch(expression, /GPL/i);
  const alternatives = expression.replace(/[()]/g, " ").split(/\s+OR\s+/);
  return alternatives.some((alternative) => permissive.includes(alternative.trim()));
}

function licenseOf(manifest: { license?: unknown; licenses?: unknown }): string {
  if (typeof manifest.license === "string") return manifest.license;
  if (Array.isArray(manifest.licenses)) {
    return manifest.licenses.map((item: { type?: string }) => item.type ?? "").join(" OR ");
  }
  return "";
}

test("the default install of the packed tarball is measured, permissive and script-free", {
  timeout: 600_000,
}, () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "groveconvert-size-"));
  try {
    const packDir = path.join(work, "pack");
    const installDir = path.join(work, "install");
    fs.mkdirSync(packDir);
    fs.mkdirSync(installDir);

    run("corepack", ["pnpm", "pack", "--pack-destination", packDir], repoRoot);
    const tarballs = fs.readdirSync(packDir).filter((name) => name.endsWith(".tgz"));
    assert.equal(tarballs.length, 1);
    const tarball = path.join(packDir, tarballs[0] as string);

    fs.writeFileSync(
      path.join(installDir, "package.json"),
      JSON.stringify({
        private: true,
        dependencies: { "@clockgrove/groveconvert": `file:${tarball}` },
      }),
    );
    run(
      "npm",
      ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"],
      installDir,
    );

    const found: Walked = { bytes: 0, files: [], packages: [] };
    walk(path.join(installDir, "node_modules"), found);
    const megabytes = (found.bytes / 1e6).toFixed(1);
    console.log(`install size: about ${megabytes} MB in ${found.packages.length} packages`);

    assert.deepEqual(
      found.files.filter((file) => path.basename(file) === "binding.gyp"),
      [],
    );
    // LiteParse ships prebuilt binaries; nothing else may bring a native addon.
    const liteparse = /^@llamaindex\/liteparse(-[^/]+)?$/;
    const strayAddons = found.files
      .filter((file) => file.endsWith(".node"))
      .map((file) => path.relative(path.join(installDir, "node_modules"), file))
      .filter((file) => !liteparse.test(file.split(path.sep).slice(0, 2).join("/")));
    assert.deepEqual(strayAddons, []);

    const offenders: string[] = [];
    for (const directory of found.packages) {
      const manifest = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
      const name = path.relative(path.join(installDir, "node_modules"), directory);
      for (const script of ["preinstall", "install", "postinstall"]) {
        if (manifest.scripts?.[script] !== undefined) offenders.push(`${name} has ${script}`);
      }
      if (!allowed(licenseOf(manifest))) offenders.push(`${name} license ${licenseOf(manifest)}`);
    }
    assert.deepEqual(offenders, []);

    // The speech models' packages are for those who add them.
    const names = found.packages.map((directory) => path.basename(directory));
    for (const heavy of ["transformers", "onnxruntime-node", "sherpa-onnx-node", "sharp"]) {
      assert.ok(!names.includes(heavy), `${heavy} is not in the default install`);
    }

    const readme = fs.readFileSync(path.join(repoRoot, "README.md"), "utf8");
    const stated = /about ([\d.]+) MB in (\d+) packages/.exec(readme);
    assert.ok(stated, "README states the install size as 'about X MB in N packages'");
    const statedMb = Number(stated[1]);
    const statedCount = Number(stated[2]);
    assert.ok(
      Math.abs(statedMb - Number(megabytes)) <= Number(megabytes) * 0.1,
      `README says ${statedMb} MB, measured ${megabytes} MB`,
    );
    assert.ok(
      Math.abs(statedCount - found.packages.length) <= found.packages.length * 0.1,
      `README says ${statedCount} packages, measured ${found.packages.length}`,
    );

    const probe = execFileSync(
      process.execPath,
      [
        "-e",
        `import("@clockgrove/groveconvert").then(async (m) => {
          const doc = await m.convert(new TextEncoder().encode("a,b\\n1,2\\n"), { name: "x.csv" });
          const a = await m.available();
          const media = await import("@clockgrove/groveconvert/media");
          const { segments } = await media.parseCaptions("WEBVTT\\n\\n00:01.000 --> 00:02.000\\nIt&#39;s\\n");
          console.log(JSON.stringify([typeof m.canonicalDocumentSchema, typeof m.convert, typeof m.estimate, doc.markdown, a.converters, a.missing, segments, media.speechModels[media.defaultSpeechModel].id]));
        })`,
      ],
      { cwd: installDir, encoding: "utf8" },
    );
    const [schemaType, convertType, estimateType, markdown, converters, missing, segments, model] =
      JSON.parse(probe.trim().split("\n").at(-1) as string);
    assert.equal(schemaType, "object");
    assert.equal(convertType, "function");
    assert.equal(estimateType, "function");
    assert.match(markdown, /\| a \| b \|/);
    assert.ok(converters.includes("liteparse"));
    assert.deepEqual(missing, []);
    assert.deepEqual(segments, [{ startS: 1, endS: 2, text: "It's" }]);
    assert.equal(model, "cohere-transcribe-2.0-nano");
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});
