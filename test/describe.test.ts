import assert from "node:assert/strict";
import { test } from "node:test";
import { available, describe } from "../src/describe.ts";
import { native, peerState, peers, wasm } from "../src/peers.ts";

const installed = (peer: typeof native) => peerState(peer).installed;

test("available() names each missing peer with its install command", async () => {
  const a = await available();
  const expected = peers.filter((p) => !installed(p)).map((p) => p.name);
  assert.deepEqual(a.missing.map((m) => m.name).sort(), expected.sort());
  for (const m of a.missing) {
    assert.equal(m.version, "2.26.0");
    assert.equal(m.install, `npm install --save-exact ${m.name}@2.26.0`);
    assert.ok(peers.some((p) => p.name === m.name && p.converter === m.converter));
  }
  for (const p of peers) assert.equal(a.converters.includes(p.converter), installed(p));
  assert.ok(a.converters.includes("pdf"));
  assert.ok(a.converters.includes("csv"));
});

test("describe() reports the converter that handles each media type", async () => {
  const routes = await describe();
  const types = routes.map((r) => r.mediaType);
  assert.deepEqual(types, [...types].sort());
  const route = (t: string) => routes.find((r) => r.mediaType === t);

  const pdf = route("application/pdf");
  assert.deepEqual(pdf?.candidates, ["liteparse", "liteparse-wasm", "pdf"]);
  const firstPdf = installed(native) ? "liteparse" : installed(wasm) ? "liteparse-wasm" : "pdf";
  assert.equal(pdf?.converter, firstPdf);

  assert.equal(route("text/csv")?.converter, "csv");

  const png = route("image/png");
  assert.deepEqual(png?.candidates, ["liteparse", "liteparse-wasm"]);
  const firstImage = installed(native)
    ? "liteparse"
    : installed(wasm)
      ? "liteparse-wasm"
      : undefined;
  assert.equal(png?.converter, firstImage);
});
