import assert from "node:assert/strict";
import { test } from "node:test";
import { azureSettings, runAzure, type AzureOptions } from "../src/azure.ts";
import { defaultLimits } from "../src/limits.ts";

const options: AzureOptions = {
  endpointEnv: "GC_TEST_AZURE_ENDPOINT",
  keyEnv: "GC_TEST_AZURE_KEY",
  retention: "provider-terms",
};
const input = {
  bytes: new Uint8Array(),
  mediaType: "image/png",
  hints: {},
  depth: 0,
  limits: { ...defaultLimits, timeoutMs: 50 },
};

test("Azure requires named variables, provider terms and a path-safe operation id", () => {
  for (const bad of [{ endpointEnv: "https://example.com" }, { keyEnv: "bad key" }]) {
    assert.throws(() => azureSettings("azure", { ...options, ...bad }), {
      code: "credential_missing",
    });
  }
  for (const bad of [{ retention: undefined }, { operationId: ".." }, { operationId: "a/b" }]) {
    assert.throws(() => azureSettings("azure", { ...options, ...bad }), { code: "invalid_input" });
  }
});

test("Azure reads credentials only at conversion and stops before a request on configuration errors", async (t) => {
  t.after(() => {
    delete process.env[options.endpointEnv];
    delete process.env[options.keyEnv];
  });
  const settings = azureSettings("azure", options);
  const run = () => runAzure(settings, input, () => assert.fail("unexpected transport"));
  delete process.env[options.endpointEnv];
  delete process.env[options.keyEnv];
  await assert.rejects(run, {
    code: "credential_missing",
    details: { converter: "azure", option: "endpointEnv" },
  });
  for (const url of [
    "http://example.com",
    "https://example.com/path",
    "https://user@example.com",
  ]) {
    process.env[options.endpointEnv] = url;
    await assert.rejects(run, { code: "invalid_input" });
  }
  process.env[options.endpointEnv] = "https://example.com";
  await assert.rejects(run, {
    code: "credential_missing",
    details: { converter: "azure", keyEnv: options.keyEnv },
  });
});

test("Azure reports the id before Retry-After and aborts the wait at the conversion deadline", async (t) => {
  t.after(() => {
    delete process.env[options.endpointEnv];
    delete process.env[options.keyEnv];
  });
  process.env[options.endpointEnv] = "https://example.com";
  process.env[options.keyEnv] = "test";
  const ids: string[] = [];
  const settings = azureSettings("azure", { ...options, onOperationId: (id) => ids.push(id) });
  let polls = 0;
  await assert.rejects(
    runAzure(settings, input, () => ({
      async submit() {
        return { location: "https://example.com/results/job-1?api-version=1", retryAfter: "60" };
      },
      async poll() {
        polls++;
        return { status: "failed" };
      },
      finish() {
        assert.fail("unexpected result");
      },
    })),
    { code: "input_refused", details: { limit: "timeoutMs" } },
  );
  assert.deepEqual(ids, ["job-1"]);
  assert.equal(polls, 0);
});
