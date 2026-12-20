import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { LiteParseModule } from "../src/liteparse-types.ts";
import { liteparseConverterWith } from "../src/converters/liteparse.ts";
import { convert } from "../src/convert.ts";
import { missingPeer } from "../src/describe.ts";
import { Registry } from "../src/registry.ts";
import {
  loadError,
  loadNativePeer,
  aiPeer,
  loadPeer,
  mistralPeer,
  openaiCompatiblePeer,
  loadWasmPeer,
  native,
  peerProblem,
  type Peer,
  peers,
  peerState,
  wasm,
} from "../src/peers.ts";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const report = readFileSync(new URL("./fixtures/pdf/report.pdf", import.meta.url));

const fakeResolve = (version: string | undefined) => (specifier: string) => {
  if (version === undefined) throw new Error(`cannot find ${specifier}`);
  const file = join(tmpdir(), `peers-test-${process.pid}-${version}.json`);
  writeFileSync(file, JSON.stringify({ version }));
  return file;
};

test("peerState reports a missing peer", () => {
  assert.deepEqual(peerState(native, fakeResolve(undefined)), { peer: native, installed: false });
});

test("peerState reports a peer at another version as not installed", () => {
  assert.deepEqual(peerState(native, fakeResolve("2.25.0")), {
    peer: native,
    installed: false,
    found: "2.25.0",
  });
});

test("peerState accepts exactly the pinned version", () => {
  assert.deepEqual(peerState(wasm, fakeResolve(wasm.version)), {
    peer: wasm,
    installed: true,
    found: wasm.version,
  });
});

test("a pinned peer that fails to load keeps its error, and available() and convert() report it", async () => {
  const broken: Peer = { ...native, name: "@example/broken-peer" };
  const resolve = fakeResolve(broken.version);
  const load = () =>
    loadPeer(
      broken,
      async () => {
        throw new Error("no prebuilt binary for this platform");
      },
      resolve,
    );
  assert.equal(await load(), undefined);
  assert.equal(loadError(broken), "no prebuilt binary for this platform");
  assert.equal(
    peerProblem(broken, resolve),
    "@example/broken-peer could not be loaded: no prebuilt binary for this platform",
  );
  assert.deepEqual(missingPeer(broken, resolve), {
    name: broken.name,
    version: broken.version,
    install: broken.install,
    converter: broken.converter,
    error: "no prebuilt binary for this platform",
  });

  const converter = liteparseConverterWith("broken", load, {
    native: true,
    problem: () => peerProblem(broken, resolve),
  });
  const reported = (e: unknown) => {
    const err = e as { code: string; message: string; details: { reasons?: string[] } };
    assert.equal(err.code, "unavailable");
    assert.match(err.message, /no prebuilt binary for this platform/);
    assert.deepEqual(err.details.reasons, [peerProblem(broken, resolve)]);
    return true;
  };
  await assert.rejects(new Registry([converter]).select("image/png"), reported);
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
  await assert.rejects(
    convert(svg, { name: "x.svg", converters: [converter], converter: "broken" }),
    reported,
  );
});

test("a missing peer is named with its install command, and not as a load error", () => {
  const resolve = fakeResolve(undefined);
  assert.equal(
    peerProblem(wasm, resolve),
    `${wasm.name}@2.26.0 is needed and is not installed; install it with: ${wasm.install}`,
  );
  assert.equal(missingPeer(wasm, resolve)?.error, undefined);
});

test("pins equal package.json peerDependencies, all optional", () => {
  const all = [...peers, mistralPeer, aiPeer, openaiCompatiblePeer];
  for (const p of all) {
    assert.equal(pkg.peerDependencies[p.name], p.version);
    assert.equal(pkg.peerDependenciesMeta[p.name].optional, true);
  }
  assert.equal(Object.keys(pkg.peerDependencies).length, all.length);
});

test("install commands name the pinned package", () => {
  for (const p of [...peers, mistralPeer, aiPeer, openaiCompatiblePeer]) {
    assert.ok(p.install.includes(`${p.name}@${p.version}`));
  }
});

const skip = (p: Peer) =>
  peerState(p).installed ? false : `${p.name} ${p.version} is not installed`;

async function parsesReport(load: () => Promise<LiteParseModule | undefined>) {
  const mod = await load();
  assert.ok(mod);
  const parser = new mod.LiteParse({
    extractBlocks: true,
    ocrEnabled: false,
    quiet: true,
  });
  const result = await parser.parse(new Uint8Array(report));
  assert.equal(result.totalPages, 2);
  assert.ok(result.pages.some((page) => (page.blocks?.length ?? 0) > 0));
  const complexity = await parser.isComplex(new Uint8Array(report));
  assert.equal(complexity.length, 2);
}

test("the native peer parses the report", { skip: skip(native) }, () =>
  parsesReport(loadNativePeer),
);
test("the wasm peer parses the report", { skip: skip(wasm) }, () => parsesReport(loadWasmPeer));
