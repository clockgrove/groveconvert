import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";

const src = (file: string) => JSON.stringify(new URL(`../src/${file}`, import.meta.url).href);

/** Runs a program in a process of its own, and says how it ended. */
function run(
  program: string,
): Promise<{ code: number | null; signal: string | null; out: string; ms: number }> {
  const started = Date.now();
  const child = spawn(process.execPath, ["--input-type=module", "-e", program], {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  });
  let out = "";
  child.stdout.on("data", (part) => (out += part));
  child.stderr.on("data", (part) => (out += part));
  return new Promise((resolve) =>
    child.on("close", (code, signal) => resolve({ code, signal, out, ms: Date.now() - started })),
  );
}

/** Many pages of text, which LiteParse takes a while to read four times at once. */
const setup = `
  import { convert } from ${src("index.ts")};
  const lines = Array.from({ length: 60 }, (_, i) => "BT /F1 9 Tf 40 " + (760 - i * 12) + " Td (Line " + i + " of the long report, with words to read) Tj ET").join("\\n");
  const count = 60;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count " + count + " /Kids [" + Array.from({ length: count }, (_, i) => i + 5 + " 0 R").join(" ") + "] >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + lines.length + " >>\\nstream\\n" + lines + "\\nendstream",
    ...Array.from({ length: count }, () => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 3 0 R >> >> >>")];
  let pdf = "%PDF-1.4\\n";
  const at = objects.map((o, i) => { const here = pdf.length; pdf += i + 1 + " 0 obj\\n" + o + "\\nendobj\\n"; return here; });
  const xref = pdf.length;
  pdf += "xref\\n0 " + (objects.length + 1) + "\\n0000000000 65535 f \\n" + at.map((n) => String(n).padStart(10, "0") + " 00000 n \\n").join("") + "trailer << /Size " + (objects.length + 1) + " /Root 1 0 R >>\\nstartxref\\n" + xref + "\\n%%EOF";
  const bytes = Buffer.from(pdf, "latin1");
  const four = (options) => [1, 2, 3, 4].map(() => convert(new Uint8Array(bytes), { name: "x.pdf", converter: "liteparse", ...options }));
`;
const program = {
  "ends by itself after calls that ran out of time": `
    const all = await Promise.allSettled(four({ signal: AbortSignal.timeout(1200) }));
    console.log(all.map((r) => r.reason?.name).join());`,
  "calls process.exit after calls that ran out of time": `
    const all = await Promise.allSettled(four({ signal: AbortSignal.timeout(1200) }));
    console.log(all.map((r) => r.reason?.name).join());
    process.exit(0);`,
  "calls process.exit during calls": `
    for (const call of four({})) call.then(() => console.log("too fast"), () => {});
    setTimeout(() => process.exit(0), 1200);`,
};
for (const [name, body] of Object.entries(program)) {
  test(`a process that ${name} ends normally`, async () => {
    const { code, signal, out } = await run(setup + body);
    assert.deepEqual([code, signal], [0, null], out);
    assert.ok(!out.includes("too fast"), "the PDF was read before the process ended");
    if (body.includes("timeout(")) assert.match(out, /^(TimeoutError,?){4}\n$/);
  });
}

test("a native call that never returns does not keep the process alive for good", async () => {
  const { signal, ms } = await run(`
    import { awaitNative, newState, watch } from ${src("native.ts")};
    const state = newState();
    new Int32Array(state)[0] = 1;
    process.on("exit", () => awaitNative(300));
    watch(state);`);
  if (process.platform !== "win32") assert.equal(signal, "SIGKILL");
  assert.ok(ms < 20_000, `${ms} ms`);
});
