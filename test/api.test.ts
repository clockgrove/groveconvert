import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isVariableDeclaration } from "typescript/unstable/ast/is";
import { API, type Symbol as TsSymbol, SymbolFlags } from "typescript/unstable/sync";
import * as groveconvert from "../src/index.ts";
import * as media from "../src/media.ts";
import * as capture from "../src/capture.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

type Entry = "index" | "media" | "capture";

function declarations(file: Entry) {
  const dir = mkdtempSync(join(tmpdir(), "grove-api-"));
  const api = new API();
  try {
    const compiler = fileURLToPath(
      new URL("./bin/tsc", import.meta.resolve("typescript/package.json")),
    );
    execFileSync(
      process.execPath,
      [
        compiler,
        "-p",
        "tsconfig.build.json",
        "--emitDeclarationOnly",
        "--removeComments",
        "--outDir",
        dir,
      ],
      { cwd: root },
    );
    const config = join(dir, "tsconfig.json");
    writeFileSync(
      config,
      JSON.stringify({ files: [`${file}.d.ts`], compilerOptions: { module: "nodenext" } }),
    );
    const project = api.updateSnapshot({ openProjects: [config] }).getProject(config);
    assert.ok(project);
    const entry = project.program.getSourceFile(join(dir, `${file}.d.ts`));
    assert.ok(entry);
    const module = project.checker.getSymbolAtLocation(entry);
    assert.ok(module);
    const shapes = new Map<string, string>();
    const credentials = new Map<string, string[]>();
    for (const exported of project.checker.getExportsOfModule(module)) {
      const symbol: TsSymbol =
        exported.flags & SymbolFlags.Alias ? project.checker.getAliasedSymbol(exported) : exported;
      assert.equal(symbol.name, exported.name);
      assert.ok(symbol.declarations.length, exported.name);
      const lines = symbol.declarations.map((handle) => {
        const node = handle.resolve();
        assert.ok(node);
        return isVariableDeclaration(node) ? node.parent.parent.getText() : node.getText();
      });
      shapes.set(exported.name, lines.join("\n"));
      if (exported.name.endsWith("Options")) {
        const type = project.checker.getDeclaredTypeOfSymbol(symbol);
        credentials.set(
          exported.name,
          project.checker
            .getPropertiesOfType(type)
            .map((field) => field.name)
            .filter((name) => name.endsWith("Env"))
            .sort(),
        );
      }
    }
    return { shapes, credentials };
  } finally {
    api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Checks the "Public declarations" of an entry point's pages against its own, and returns those. */
function checkPage(file: Entry, docs: string[], exported: object) {
  const { shapes, credentials } = declarations(file);
  const entries = docs.flatMap((doc) => {
    const section = readFileSync(join(root, doc), "utf8").split("## Public declarations\n")[1];
    assert.ok(section, doc);
    return [...section.matchAll(/^```ts\n([\s\S]*?)\n```$/gm)].flatMap((match) =>
      match[1]?.split("\n\n"),
    );
  });
  const formatted = execFileSync(
    process.execPath,
    [
      fileURLToPath(import.meta.resolve("@biomejs/biome/bin/biome")),
      "format",
      "--stdin-file-path=api.d.ts",
    ],
    {
      cwd: root,
      input: [...shapes.values()].join("\n\n"),
      encoding: "utf8",
    },
  );
  assert.deepEqual(entries.sort(), formatted.trim().split("\n\n").sort());

  const values = new Set<string>();
  for (const entry of entries) {
    const name = entry?.match(/^export declare (?:class|const|function) (\w+)/)?.[1];
    if (name) values.add(name);
  }
  assert.deepEqual(Object.keys(exported).sort(), [...values].sort());

  return { shapes, credentials };
}

test("the media reference matches every export and its declaration", () => {
  checkPage("media", ["docs/media.md"], media);
});

test("the capture reference matches every export and its declaration", () => {
  checkPage("capture", ["docs/capture.md"], capture);
});

test("the API reference matches every package export and its declaration", async (t) => {
  // The converters of the root entry point have their declarations on their own page.
  const services = readdirSync(join(root, "docs/hosted"))
    .map((name) => `docs/hosted/${name}`)
    .filter((doc) => readFileSync(join(root, doc), "utf8").includes("## Public declarations\n"));
  const { shapes, credentials } = checkPage("index", ["docs/api.md", ...services], groveconvert);

  await t.test("hosted factories take matching options and name credentials with Env", () => {
    const factories = [...shapes].filter(
      ([name, shape]) => name.endsWith("Converter") && shape.startsWith("export declare function"),
    );
    assert.ok(factories.length > 0);
    for (const [name, shape] of factories) {
      const options = name.charAt(0).toUpperCase() + name.slice(1, -"Converter".length) + "Options";
      assert.equal(shape, `export declare function ${name}(options: ${options}): Converter;`);
      const fields =
        name === "textractConverter"
          ? ["accessKeyIdEnv", "secretAccessKeyEnv", "sessionTokenEnv"]
          : name.startsWith("azure")
            ? ["endpointEnv", "keyEnv"]
            : ["keyEnv"];
      assert.deepEqual(credentials.get(options), fields, options);
    }
  });
});
