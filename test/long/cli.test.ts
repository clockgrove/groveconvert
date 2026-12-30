import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { convert } from "../../src/index.ts";
import { fixtures, run } from "../support/cli.ts";

test("the command prints Markdown, JSON, an outline or chunks", async () => {
  const doc = await convert(readFileSync(join(fixtures, "xlsx/budget.xlsx")), {
    name: "budget.xlsx",
  });
  assert.deepEqual(run(["xlsx/budget.xlsx"]), { status: 0, out: doc.markdown, err: "" });
  assert.deepEqual(JSON.parse(run(["--json", "xlsx/budget.xlsx"]).out), doc);
  assert.equal(
    run(["--outline", "xlsx/budget.xlsx"]).out,
    "0\t## Budget\tBudget!B2:E4\n135\t## Notes\tNotes!A1:A2\n",
  );
  const chunks = run(["--chunks", "--max-chars", "80", "xlsx/budget.xlsx"]).out.trim().split("\n");
  assert.ok(chunks.length > 2);
  assert.match(JSON.parse(chunks[0] as string).cite, /^Budget!/);
});
