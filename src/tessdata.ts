import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { ConvertError } from "./errors.ts";

/** SHA-256 of the decompressed `eng.traineddata` that `@tesseract.js-data/eng` 1.0.0 ships (5199098 bytes). */
export const ENGLISH_TESSDATA_SHA256 =
  "5dc5d8d640a212c9d6184921ba103b186f50e0fed9ee716c53e6b312b400d747";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The per-user cache root: `XDG_CACHE_HOME`, else the platform's usual cache folder. */
export function cacheRoot(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (env.XDG_CACHE_HOME) return env.XDG_CACHE_HOME;
  if (platform === "win32") return env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
  if (platform === "darwin") return join(homedir(), "Library", "Caches");
  return join(homedir(), ".cache");
}

async function hasData(file: string): Promise<boolean> {
  try {
    return sha256(await readFile(file)) === ENGLISH_TESSDATA_SHA256;
  } catch {
    return false;
  }
}

async function install(folder: string, data: Uint8Array): Promise<void> {
  await mkdir(folder, { recursive: true });
  const temp = join(
    folder,
    `.eng-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  try {
    await writeFile(temp, data);
    await rename(temp, join(folder, "eng.traineddata"));
  } catch (cause) {
    await rm(temp, { force: true }).catch(() => {});
    throw cause;
  }
}

/** Unmemoised `bundledTessdata`, reading the cache root from `env`; exported for tests. */
export async function prepareTessdata(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const cached = join(cacheRoot(env), "groveconvert", "tessdata", ENGLISH_TESSDATA_SHA256);
  if (await hasData(join(cached, "eng.traineddata"))) return cached;

  const require = createRequire(import.meta.url);
  const packageDir = dirname(require.resolve("@tesseract.js-data/eng/package.json"));
  const data = gunzipSync(await readFile(join(packageDir, "4.0.0_best_int", "eng.traineddata.gz")));
  const got = sha256(data);
  if (got !== ENGLISH_TESSDATA_SHA256) {
    throw new ConvertError(
      "unavailable",
      `the bundled English OCR data has SHA-256 ${got}, expected ${ENGLISH_TESSDATA_SHA256}`,
      { converter: "liteparse" },
    );
  }
  try {
    await install(cached, data);
    return cached;
  } catch {
    try {
      const folder = await mkdtemp(join(tmpdir(), "groveconvert-tessdata-"));
      await install(folder, data);
      return folder;
    } catch (cause) {
      throw new ConvertError(
        "unavailable",
        `the bundled English OCR data could not be written: ${cause instanceof Error ? cause.message : String(cause)}`,
        { converter: "liteparse" },
      );
    }
  }
}

let pending: Promise<string> | undefined;

/** A folder holding the bundled `eng.traineddata`, verified against the pinned hash; prepared once per process, never from the network. */
export function bundledTessdata(): Promise<string> {
  if (pending === undefined) {
    pending = prepareTessdata();
    pending.catch(() => {
      pending = undefined;
    });
  }
  return pending;
}
