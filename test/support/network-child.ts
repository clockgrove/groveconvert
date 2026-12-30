import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// `--import` takes a module specifier, so a file URL: a bare Windows path (D:\...) reads as scheme "d:".
const trap = new URL("./no-network.ts", import.meta.url).href;
const indexUrl = new URL("../../src/index.ts", import.meta.url).href;
const fixtures = fileURLToPath(new URL("../fixtures/", import.meta.url));

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  /** What reached the proxy sink: one entry per connection, then its first request line. */
  proxied: string[];
}

/**
 * Runs a script in a child with the JS-level trap preloaded and every proxy variable pointing at a local
 * sink that forwards nothing. Native code that makes its own HTTP requests (a peer's addon fetching OCR
 * data, say) goes through the proxy variables, so the sink records what the JS trap cannot see.
 */
export async function runChild(
  script: string,
  workerScript = "",
  files: Record<string, Uint8Array> = {},
): Promise<Run> {
  const dir = mkdtempSync(join(tmpdir(), "no-network-"));
  const cache = join(dir, "cache");
  mkdirSync(cache);
  const proxied: string[] = [];
  const sink = createServer((socket) => {
    proxied.push("connection");
    socket.once("data", (d) => proxied.push(d.toString("latin1").split("\r\n")[0] ?? ""));
    socket.on("error", () => {});
    setTimeout(() => socket.destroy(), 100);
  });
  await new Promise<void>((resolve) => sink.listen(0, "127.0.0.1", resolve));
  const address = sink.address();
  const proxy = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  // The bundled English OCR data is unpacked once into the cache, the only place the child may write.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NO_PROXY: "",
    no_proxy: "",
    XDG_CACHE_HOME: cache,
  };
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) {
    env[name] = proxy;
    env[name.toLowerCase()] = proxy;
  }
  try {
    const file = join(dir, "run.mjs");
    writeFileSync(file, script);
    writeFileSync(join(dir, "worker.mjs"), workerScript);
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
    const child = spawn(
      process.execPath,
      [
        "--import",
        trap,
        "--permission",
        "--allow-fs-read=*",
        `--allow-fs-write=${cache}`,
        "--allow-worker",
        "--allow-addons",
        file,
        indexUrl,
        fixtures,
        dir,
      ],
      { env, timeout: 120000 },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      stdout += d;
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => {
      stderr += d;
    });
    const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
    return { status, stdout, stderr, proxied };
  } finally {
    await new Promise((resolve) => sink.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}

export const lastLine = (r: Run) => JSON.parse(r.stdout.trim().split("\n").pop() as string);
