import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { ConvertError, hostedService, type HostedServiceOptions } from "../src/index.ts";
import type { ServiceRequest } from "../src/index.ts";

const keyEnv = "HOSTED_SERVICE_TEST_KEY";
const key = "test-key-456";
afterEach(() => {
  delete process.env[keyEnv];
});

function service(replies: (() => Response)[], options: Partial<HostedServiceOptions> = {}) {
  process.env[keyEnv] = key;
  const requests: Request[] = [];
  const client = hostedService({
    id: "my-service",
    keyEnv,
    fetch: async (url, init) => {
      requests.push(new Request(url, init));
      return (replies[requests.length - 1] ?? replies.at(-1) ?? assert.fail())();
    },
    ...options,
  });
  return { client, requests };
}

async function failure(
  reply: () => Response,
  request?: ServiceRequest,
  options?: Partial<HostedServiceOptions>,
) {
  const { client } = service([reply], options);
  const e = await client.request("https://api.example.com/v1", request).then(
    () => assert.fail("it did not fail"),
    (thrown: unknown) => thrown,
  );
  assert.ok(e instanceof ConvertError);
  assert.doesNotMatch(JSON.stringify([e.message, e.details, String(e.cause)]), /test-key/);
  return e;
}

test("a request carries the key, follows no redirect and gives the JSON", async () => {
  const { client, requests } = service([() => Response.json({ ok: 1 })]);
  assert.equal(client.available(), true);
  assert.deepEqual(await client.request("https://api.example.com/a"), { ok: 1 });
  await client.request("https://api.example.com/b", { body: "{}", headers: { "x-a": "1" } });
  const seen = requests.map((r) => [r.method, r.redirect, r.headers.get("authorization")]);
  assert.deepEqual(seen, [
    ["GET", "error", `Bearer ${key}`],
    ["POST", "error", `Bearer ${key}`],
  ]);
  assert.equal(requests[1]?.headers.get("x-a"), "1");
  const other = service([() => Response.json(null)], { auth: (k) => ({ "x-api-key": k }) });
  assert.equal(await other.client.request("http://localhost:8080/"), null);
  assert.equal(other.requests[0]?.headers.get("x-api-key"), key);
  assert.equal(other.requests[0]?.headers.has("authorization"), false);
});

test("without a key, or to an address that is not safe, nothing is sent", async () => {
  const { client, requests } = service([() => Response.json({})]);
  for (const url of ["http://api.example.com/", "file:///etc/passwd", "api.example.com"]) {
    await assert.rejects(client.request(url), { code: "invalid_input" });
  }
  await assert.rejects(client.request("https://a.example/", { signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
  delete process.env[keyEnv];
  assert.equal(client.available(), false);
  await assert.rejects(client.request("https://a.example/"), { code: "credential_missing" });
  assert.equal(requests.length, 0);
  assert.throws(() => hostedService({ id: "x", keyEnv: "not a name" }), {
    code: "credential_missing",
  });
});

test("each status has its own reason", async () => {
  for (const [status, code, reason] of [
    [400, "convert_failed", "request_refused"],
    [401, "service_failed", "credential_rejected"],
    [402, "service_failed", "over_quota"],
    [403, "service_failed", "credential_rejected"],
    [408, "service_failed", "timeout"],
    [413, "input_refused", "too_large"],
    [500, "service_failed", "unavailable"],
  ] as const) {
    const e = await failure(() => new Response(`${key} is wrong`, { status }));
    assert.deepEqual(
      [e.code, e.details],
      [
        code,
        {
          service: "my-service",
          reason,
          status,
          ...(reason === "credential_rejected" ? { keyEnv } : {}),
        },
      ],
    );
  }
  const page = await failure(() => new Response("<h1>Welcome</h1>"));
  assert.deepEqual([page.code, page.details.reason], ["service_failed", "unavailable"]);
  const long = await failure(() => Response.json("x".repeat(100)), { maxReplyBytes: 50 });
  assert.equal(long.details.reason, "reply_too_large");
});

test("the service's own words are kept, without the key", async () => {
  const reply = () => Response.json({ why: `${key} has no credit` }, { status: 400 });
  const explain: HostedServiceOptions["explain"] = ({ status, body }) => ({
    code: "service_failed",
    reason: "over_quota",
    message: (body as { why: string }).why,
    details: { seen: status },
  });
  const e = await failure(reply, {}, { explain });
  assert.equal(e.message, "my-service: [redacted] has no credit");
  assert.deepEqual(
    [e.code, e.details.reason, e.details.seen],
    ["service_failed", "over_quota", 400],
  );
  const { client } = service([() => Response.json("done")]);
  await client.request("https://a.example/");
  process.env[keyEnv] = "another";
  assert.equal(client.redact(`${key} failed`), "[redacted] failed");
  const own = await failure(reply, {}, { explain: () => ({ code: "invalid_input" }) });
  assert.deepEqual([own.code, own.details.reason], ["invalid_input", undefined]);
});

test("a busy service is asked again, while there is time", async () => {
  const busy = (after: string) => () =>
    new Response("", { status: 429, headers: { "retry-after": after } });
  const { client, requests } = service([busy("0"), busy("0"), () => Response.json("done")]);
  assert.equal(await client.request("https://a.example/", { body: "x" }), "done");
  assert.equal(requests.length, 3);
  const e = await failure(busy("30"), { timeoutMs: 1000 });
  assert.deepEqual([e.details.reason, e.details.retryAfterS], ["over_quota", 30]);
});

test("a call ends at its time limit, or when its caller stops it", async () => {
  process.env[keyEnv] = key;
  const client = hostedService({
    id: "slow",
    keyEnv,
    fetch: (_, init) =>
      new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
      ),
  });
  await assert.rejects(client.request("https://a.example/", { timeoutMs: 20 }), {
    code: "service_failed",
    details: { service: "slow", reason: "timeout" },
  });
  const signal = AbortSignal.timeout(20);
  await assert.rejects(client.request("https://a.example/", { signal }), { name: "TimeoutError" });
  const lost = await failure(() => {
    throw new TypeError("fetch failed", { cause: new Error(`connect failed for ${key}`) });
  });
  assert.equal(lost.message, "my-service: the request failed: connect failed for [redacted]");
  assert.deepEqual([lost.code, lost.details.reason], ["service_failed", "unavailable"]);
});
