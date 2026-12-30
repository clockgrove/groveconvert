import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { testArgs } from "../scripts/test.ts";

test("the test command runs only the files it is given, with options before them", () => {
  const all = "test/**/*.test.ts";
  const units = globSync(all, { exclude: ["test/long/**"] }).sort();
  assert.ok(units.includes(join("test", "test-command.test.ts")));
  assert.ok(globSync(all).length > units.length);
  const four = "--test-concurrency=4";
  const cases: [string[], string[]][] = [
    [[], [four, ...units]],
    [["--all"], [four, all]],
    [
      ["test/long/plain.test.ts", "test/plain.test.ts"],
      [four, "test/long/plain.test.ts", "test/plain.test.ts"],
    ],
    [["test/a.test.ts"], [four, "test/a.test.ts"]],
    [
      ["test/a.test.ts", "--test-name-pattern", "b c"],
      [four, "--test-name-pattern", "b c", "test/a.test.ts"],
    ],
    [
      ["--", "test/a.test.ts", "--test-name-pattern=b"],
      [four, "--test-name-pattern=b", "test/a.test.ts"],
    ],
    [
      ["--test-only", "test/a.test.ts"],
      [four, "--test-only", "test/a.test.ts"],
    ],
    [
      ["--test-name-pattern", "b"],
      [four, "--test-name-pattern", "b", ...units],
    ],
    [["--test-concurrency=1"], ["--test-concurrency=1", ...units]],
  ];
  for (const [given, args] of cases) assert.deepEqual(testArgs(given), args);
});
