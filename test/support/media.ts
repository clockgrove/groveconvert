import { execFileSync } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

/** FFmpeg from GROVECONVERT_TEST_FFMPEG, else from PATH. */
function find(): string | undefined {
  if (process.env.GROVECONVERT_TEST_FFMPEG) return process.env.GROVECONVERT_TEST_FFMPEG;
  const name = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return join(dir, name);
    } catch {
      // not in this folder
    }
  }
  return undefined;
}

const found = find();
if (!found && process.env.GROVECONVERT_REQUIRE_FFMPEG) throw new Error("No FFmpeg on PATH");

export const ffmpeg = found ?? "ffmpeg";
/** For `test(name, { skip }, ...)`: CI has FFmpeg and sets GROVECONVERT_REQUIRE_FFMPEG. */
export const skip = found ? false : "needs FFmpeg";

export const speech = fileURLToPath(new URL("../fixtures/speech/phoebe.wav", import.meta.url));

/** A folder for one test file, with a way to make media in it. */
export function mediaFolder() {
  const dir = mkdtempSync(join(tmpdir(), "groveconvert-media-test-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    make(name: string, ...args: string[]): string {
      const path = join(dir, name);
      execFileSync(ffmpeg, ["-nostdin", "-loglevel", "error", "-y", ...args, path]);
      return path;
    },
  };
}

/**
 * Gives this process a temporary folder of its own, so that test files that run at the same time do not see
 * each other's folders. Returns a way to list the ones that GroveConvert left there.
 */
export function ownTemporaryFolder(dir: string): () => string[] {
  const own = join(dir, "tmp");
  mkdirSync(own);
  for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = own;
  return () => readdirSync(own).filter((n) => n.startsWith("groveconvert-"));
}

/** Seconds until the sound first passes a level that is clearly speech. */
export function soundStartsAt(samples: Float32Array, sampleRate: number): number {
  return samples.findIndex((s) => Math.abs(s) > 0.02) / sampleRate;
}

export async function all<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
}
