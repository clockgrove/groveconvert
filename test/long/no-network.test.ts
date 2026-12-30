import assert from "node:assert/strict";
import { test } from "node:test";
import { runChild } from "../support/network-child.ts";

const convertAll = `
import { readdirSync, readFileSync } from "node:fs";
const [indexUrl, root] = process.argv.slice(2);
const { convert, estimate } = await import(indexUrl);
let converted = 0;
let failed = 0;
for (const dir of readdirSync(root)) {
  if (dir === "hostile" || dir === "liteparse" || dir === "hosted" || dir === "speech") continue;
  for (const name of readdirSync(root + dir)) {
    if (name.endsWith(".ts")) continue;
    const bytes = readFileSync(root + dir + "/" + name);
    try {
      await estimate(bytes, { name });
      await convert(bytes, { name });
      converted++;
    } catch (e) {
      if (e?.code === "input_refused" && name === "encrypted.pdf") { converted++; continue; }
      failed++;
      console.error("FAILED", dir + "/" + name, e?.message);
    }
  }
}
const attempts = globalThis.__networkAttempts ?? [];
console.log(JSON.stringify({ converted, failed, attempts }));
process.exit(failed === 0 && attempts.length === 0 && converted > 20 ? 0 : 1);
`;

test("converting every fixture with the permission model and no network opens no connection", async () => {
  const r = await runChild(convertAll);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /NETWORK_ATTEMPT/);
  assert.deepEqual(r.proxied, []);
});
