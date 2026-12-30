import assert from "node:assert/strict";
import { test } from "node:test";
import { cases } from "../../benchmark/cases.ts";
import { keyOf, readBaseline, regressions, runBenchmark } from "../../benchmark/run.ts";

test("no local converter scores below the benchmark's baseline", async () => {
  const results = await runBenchmark();
  assert.equal(results.length, cases.flatMap((c) => c.files).length);
  const baseline = await readBaseline();
  assert.deepEqual(
    results.map(keyOf).filter((key) => !(key in baseline)),
    [],
    "files the baseline lacks; run `pnpm benchmark --update`",
  );
  assert.deepEqual(regressions(results, baseline), []);
});
