import assert from "node:assert/strict";
import { test } from "node:test";
import { testArgs } from "../scripts/test.ts";

test("the test command runs only the files it is given, with options before them", () => {
  const all = "test/**/*.test.ts";
  const four = "--test-concurrency=4";
  const cases: [string[], string[]][] = [
    [[], [four, all]],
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
      [four, "--test-name-pattern", "b", all],
    ],
    [["--test-concurrency=1"], ["--test-concurrency=1", all]],
  ];
  for (const [given, args] of cases) assert.deepEqual(testArgs(given), args);
});
