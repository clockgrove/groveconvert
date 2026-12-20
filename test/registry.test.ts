import assert from "node:assert/strict";
import { test } from "node:test";
import type { Converter } from "../src/converter.ts";
import { ConvertError } from "../src/errors.ts";
import { Registry } from "../src/registry.ts";

function stub(
  id: string,
  over: { accepts?: string[]; leavesMachine?: boolean; available?: boolean } = {},
): Converter & { calls: number } {
  const c = {
    id,
    revision: "1",
    accepts: over.accepts ?? ["text/csv"],
    leavesMachine: over.leavesMachine ?? false,
    paid: false,
    deterministic: true,
    calls: 0,
    available: async () => over.available ?? true,
    estimate: async () => ({ mediaType: "text/csv", bytes: 0, pages: 1, pagesExact: false }),
    convert: async () => {
      c.calls++;
      throw new Error("must not run");
    },
  };
  return c;
}

async function code(p: Promise<unknown>): Promise<ConvertError> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof ConvertError);
    return e;
  }
  throw new assert.AssertionError({ message: "expected a ConvertError" });
}

test("register, list and get", () => {
  const a = stub("a");
  const r = new Registry([a]);
  const b = stub("b");
  assert.equal(r.register(b), r);
  assert.deepEqual(r.list(), [a, b]);
  assert.equal(r.get("b"), b);
  assert.equal(r.get("zzz"), undefined);
});

test("local converters win in registration order, hosted ones never unnamed", async () => {
  const hosted = stub("hosted", { leavesMachine: true });
  const first = stub("first");
  const second = stub("second");
  const r = new Registry([hosted, first, second]);
  assert.equal(await r.select("text/csv"), first);
});

test("an unavailable local converter is skipped for the next available one", async () => {
  const r = new Registry([stub("down", { available: false }), stub("up")]);
  assert.equal((await r.select("text/csv")).id, "up");
});

test("no available local converter is unavailable", async () => {
  const r = new Registry([
    stub("down", { available: false }),
    stub("hosted", { leavesMachine: true }),
  ]);
  assert.equal((await code(r.select("text/csv"))).code, "unavailable");
});

test("only hosted converters give hosted_not_named and never run", async () => {
  const hosted = stub("hosted", { leavesMachine: true });
  const err = await code(new Registry([hosted]).select("text/csv"));
  assert.equal(err.code, "hosted_not_named");
  assert.equal(hosted.calls, 0);
  assert.deepEqual(err.details.converters, ["hosted"]);
  assert.equal(
    err.details.hint,
    'Pass { converter: "hosted" } to send it to hosted (it leaves this machine)',
  );
  assert.ok(err.message.endsWith(err.details.hint as string));
});

test("several hosted candidates are all listed in the hint", async () => {
  const err = await code(
    new Registry([stub("h1", { leavesMachine: true }), stub("h2", { leavesMachine: true })]).select(
      "text/csv",
    ),
  );
  assert.deepEqual(err.details.converters, ["h1", "h2"]);
  assert.match(err.details.hint as string, /"h1".*"h2"/);
});

test("unavailable local converters name the hosted ones that could take over", async () => {
  const r = new Registry([
    stub("local", { available: false }),
    stub("hosted", { leavesMachine: true }),
  ]);
  const err = await code(r.select("text/csv"));
  assert.equal(err.code, "unavailable");
  assert.deepEqual(err.details.converters, ["hosted"]);
  assert.match(err.details.hint as string, /hosted/);
});

test("no converter for the type is converter_missing", async () => {
  const err = await code(new Registry([stub("a")]).select("text/vtt"));
  assert.equal(err.code, "converter_missing");
  assert.equal(err.details.mediaType, "text/vtt");
});

test("a named hosted converter is returned", async () => {
  const hosted = stub("hosted", { leavesMachine: true });
  assert.equal(await new Registry([stub("a"), hosted]).select("text/csv", "hosted"), hosted);
});

test("a named converter must exist, accept the type and be available", async () => {
  const r = new Registry([stub("a"), stub("down", { available: false })]);
  const unknown = await code(r.select("text/csv", "nope"));
  assert.equal(unknown.code, "converter_missing");
  assert.equal(unknown.details.converter, "nope");
  const wrong = await code(r.select("text/vtt", "a"));
  assert.equal(wrong.code, "converter_missing");
  assert.deepEqual([wrong.details.converter, wrong.details.mediaType], ["a", "text/vtt"]);
  assert.equal((await code(r.select("text/csv", "down"))).code, "unavailable");
});
