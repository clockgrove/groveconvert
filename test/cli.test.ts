import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { convert } from "../src/index.ts";
import { serve } from "../src/mcp.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const run = (args: string[], input = "") => {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd: fixtures, encoding: "utf8", input });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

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

test("the command reads standard input and part of a file, and puts warnings on standard error", () => {
  assert.equal(
    run(["-", "--name", "x.csv"], "a,b\n1,2\n").out,
    "| a | b |\n| - | - |\n| 1 | 2 |\n",
  );
  const part = run(["--pages", "2", "xlsx/budget.xlsx"]);
  assert.match(part.out, /^## Notes/);
  assert.match(part.err, /pages_selected/);
  assert.match(run(["email/note.eml"]).err, /2 attachment\(s\)/);
});

test("the exit status is 1 for a file that fails and 2 for wrong usage", () => {
  const locked = run(["pdf/encrypted.pdf"]);
  assert.equal(locked.status, 1);
  assert.match(locked.err, /^input_refused: /);
  assert.equal(run(["missing.pdf"]).status, 1);
  for (const args of [
    [],
    ["--nope", "x"],
    ["a", "b"],
    ["--json", "--chunks", "x"],
    ["--timeout", "0", "x"],
  ]) {
    const r = run(args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.err, /--help/);
  }
  assert.match(run(["--help"]).out, /^Usage/);
});

let dir: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "groveconvert-mcp-"));
  mkdirSync(join(dir, "root"));
  mkdirSync(join(dir, "root2"));
  writeFileSync(join(dir, "secret.txt"), "secret");
  writeFileSync(join(dir, "root2", "secret.txt"), "secret");
  symlinkSync(join(dir, "secret.txt"), join(dir, "root", "link.txt"));
  writeFileSync(
    join(dir, "root", "guide.md"),
    "# Owls\n\nThey hunt.\n\n## Barn owl\n\nA heart-shaped face.\n",
  );
  writeFileSync(join(dir, "root", "note.eml"), readFileSync(join(fixtures, "email/note.eml")));
});
after(() => rmSync(dir, { recursive: true, force: true }));

interface Reply {
  id: unknown;
  result?: Record<string, unknown> & { content?: { text: string }[]; isError?: boolean };
  error?: { code: number };
}

/** Sends the lines to a server, waits for `expected` replies, then ends its input. */
async function talk(lines: (object | string)[], expected: number): Promise<Reply[]> {
  const input = new PassThrough();
  const output = new PassThrough({ encoding: "utf8" });
  let text = "";
  const done = serve({ roots: [join(dir, "root")], input, output });
  const enough = new Promise<void>((resolve) => {
    output.on("data", (d) => {
      text += d;
      if (text.split("\n").length > expected) resolve();
    });
  });
  for (const line of lines) {
    input.write(
      `${typeof line === "string" ? line : JSON.stringify({ jsonrpc: "2.0", ...line })}\n`,
    );
  }
  await enough;
  input.end();
  await done;
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Reply);
}
const call = (id: number, name: string, args: object) => ({
  id,
  method: "tools/call",
  params: { name, arguments: args },
});

test("the MCP server introduces itself and answers what it does not know with an error", async () => {
  const hello = (id: number, protocolVersion: string) => ({
    id,
    method: "initialize",
    params: { protocolVersion, capabilities: {}, clientInfo: { name: "t", version: "1" } },
  });
  const [old, unknown, tools, ping, method, broken, batch] = await talk(
    [
      hello(1, "2024-11-05"),
      { method: "notifications/initialized" },
      hello(2, "1999-01-01"),
      { id: 3, method: "tools/list" },
      { id: "p", method: "ping" },
      { id: 5, method: "resources/list" },
      "{nope",
      "[]",
    ],
    7,
  );
  assert.equal(old?.result?.protocolVersion, "2024-11-05");
  assert.equal(unknown?.result?.protocolVersion, "2025-11-25");
  assert.deepEqual(
    (tools?.result?.tools as { name: string }[] | undefined)?.map((t) => t.name),
    ["convert_file", "outline_file", "search_file"],
  );
  assert.deepEqual(ping, { jsonrpc: "2.0", id: "p", result: {} });
  assert.equal(method?.error?.code, -32601);
  assert.equal(broken?.error?.code, -32700);
  assert.equal(batch?.error?.code, -32600);
});

test("the MCP tools read a file in parts, list its headings and find passages", async () => {
  const [first, second, outline, found, none, mail, child] = await talk(
    [
      call(1, "convert_file", { path: "guide.md", maxChars: 25 }),
      call(2, "convert_file", { path: join(dir, "root", "guide.md"), start: 20 }),
      call(3, "outline_file", { path: "guide.md" }),
      call(4, "search_file", { path: "guide.md", query: "HEART face" }),
      call(5, "search_file", { path: "guide.md", query: "zebra" }),
      call(6, "convert_file", { path: "note.eml" }),
      call(7, "convert_file", { path: "note.eml", attachment: 1 }),
    ],
    7,
  );
  const text = (r: Reply | undefined, i = 0) => r?.result?.content?.[i]?.text ?? "";
  const about = JSON.parse(text(first, 1));
  assert.equal(text(first), "# Owls\n\nThey hunt.\n\n");
  assert.equal(about.nextStart, 20);
  assert.equal(text(second), "## Barn owl\n\nA heart-shaped face.\n");
  assert.equal(JSON.parse(text(second, 1)).nextStart, undefined);
  assert.match(text(outline), /^20\t## Barn owl\tOwls > Barn owl$/m);
  assert.match(text(found), /^\[Owls > Barn owl[^\n]*offset 20\]\n[\s\S]*heart-shaped/);
  assert.match(text(none), /No passage/);
  assert.equal(JSON.parse(text(mail, 1)).attachments[0], "1: text/csv");
  assert.match(text(child), /^\| Region/);
});

test("the MCP server reads nothing outside its folders and explains wrong arguments", async () => {
  const wrong: [string, object][] = [
    ["convert_file", { path: "../secret.txt" }],
    ["convert_file", { path: join(dir, "secret.txt") }],
    ["convert_file", { path: "../root2/secret.txt" }],
    ["convert_file", { path: "link.txt" }],
    ["convert_file", { path: "." }],
    ["convert_file", { path: 3 }],
    ["convert_file", { path: "guide.md", maxChars: 0 }],
    ["convert_file", { path: "guide.md", pages: "1" }],
    ["convert_file", { path: "guide.md", attachment: 1 }],
    ["convert_file", { path: "guide.md", other: 1 }],
    ["search_file", { path: "guide.md" }],
    ["search_file", { path: "guide.md", query: "?!" }],
    ["nope", { path: "guide.md" }],
  ];
  const replies = await talk(
    wrong.map(([name, args], i) => call(i, name, args)),
    wrong.length,
  );
  for (const [i, r] of replies.entries()) {
    assert.equal(r.result?.isError, true, JSON.stringify(wrong[i]));
    assert.doesNotMatch(JSON.stringify(r), /"secret"/);
  }
});

test("a cancelled MCP call gets no answer, and the next one runs", async () => {
  writeFileSync(join(dir, "root", "scan.pdf"), readFileSync(join(fixtures, "pdf/scanned.pdf")));
  const replies = await talk(
    [
      call(1, "convert_file", { path: "scan.pdf" }),
      { method: "notifications/cancelled", params: { requestId: 1 } },
      call(2, "convert_file", { path: "guide.md" }),
    ],
    1,
  );
  assert.deepEqual(
    replies.map((r) => r.id),
    [2],
  );
});

test("--article gives a page's main text, and --url completes its links", () => {
  const page = "html/page-news.html";
  const r = run([page, "--article", "--url", "https://tide.example/2026/"]);
  assert.equal(r.status, 0);
  assert.match(r.out, /^# Harbour bridge reopens after repairs\n/);
  assert.match(r.out, /https:\/\/tide\.example\/reports\/bridge\.pdf/);
  assert.equal(run([page, "--url", "tide"]).status, 2);
});
