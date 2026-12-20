import assert from "node:assert/strict";
import { test } from "node:test";
import type { Converter } from "../src/converter.ts";
import { available, describe } from "../src/describe.ts";
import { native } from "../src/peers.ts";

test("available() lists LiteParse, a dependency, and names nothing missing", async () => {
  const a = await available();
  assert.ok(a.converters.includes("liteparse"));
  assert.ok(a.converters.includes("pdf"));
  assert.ok(a.converters.includes("csv"));
  assert.ok(!a.missing.some((m) => m.name === native.name));
  assert.deepEqual(a.missing, []);
});

test("describe() reports the converter that handles each media type", async () => {
  const routes = await describe();
  const types = routes.map((r) => r.mediaType);
  assert.deepEqual(types, [...types].sort());
  const route = (t: string) => routes.find((r) => r.mediaType === t);

  const pdf = route("application/pdf");
  assert.deepEqual(pdf?.candidates, ["liteparse", "pdf"]);
  assert.equal(pdf?.converter, "liteparse");

  assert.deepEqual(pdf?.hosted, []);
  assert.equal(route("text/csv")?.converter, "csv");

  const png = route("image/png");
  assert.deepEqual(png?.candidates, ["liteparse"]);
  assert.equal(png?.converter, "liteparse");
});

test("describe() lists the caller's hosted converters apart from the chosen one, without any key", async () => {
  process.env.GC_DESCRIBE_KEY = "sk-describe-secret-value";
  const hosted: Converter = {
    id: "remote",
    revision: "1",
    accepts: ["text/csv", "application/x-remote"],
    leavesMachine: true,
    paid: true,
    deterministic: false,
    options: { model: "m" },
    available: async () => true,
    estimate: async () => ({ mediaType: "text/csv", bytes: 0, pages: 1, pagesExact: false }),
    convert: async () => {
      throw new Error("must not run");
    },
  };
  const routes = await describe({ converters: [hosted] });
  const csv = routes.find((r) => r.mediaType === "text/csv");
  assert.equal(csv?.converter, "csv");
  assert.deepEqual(csv?.hosted, ["remote"]);
  const only = routes.find((r) => r.mediaType === "application/x-remote");
  assert.equal(only?.converter, undefined);
  assert.deepEqual(only?.hosted, ["remote"]);
  assert.ok(!JSON.stringify(routes).includes(process.env.GC_DESCRIBE_KEY));
  delete process.env.GC_DESCRIBE_KEY;
});
