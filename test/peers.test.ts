import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import type { LiteParseModule } from "../src/liteparse-types.ts";
import {
  loadNativePeer,
  loadWasmPeer,
  native,
  type Peer,
  peers,
  peerState,
  wasm,
} from "../src/peers.ts";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const report = readFileSync(new URL("./fixtures/pdf/report.pdf", import.meta.url));

const fakeResolve = (version: string | undefined) => (specifier: string) => {
  if (version === undefined) throw new Error(`cannot find ${specifier}`);
  const file = `${process.env.TMPDIR ?? "/tmp"}/peers-test-${process.pid}-${version}.json`;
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

test("pins equal package.json peerDependencies, all optional", () => {
  for (const p of peers) {
    assert.equal(pkg.peerDependencies[p.name], p.version);
    assert.equal(pkg.peerDependenciesMeta[p.name].optional, true);
  }
  assert.equal(Object.keys(pkg.peerDependencies).length, peers.length);
});

test("install commands name the pinned package", () => {
  for (const p of peers) assert.ok(p.install.includes(`${p.name}@${p.version}`));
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
