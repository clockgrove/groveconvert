import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  bundledTessdata,
  cacheRoot,
  ENGLISH_TESSDATA_SHA256,
  fallbackFolder,
  prepareTessdata,
} from "../src/tessdata.ts";

const scratch = mkdtempSync(join(tmpdir(), "tessdata-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
// A cache root below a regular file cannot be created on any platform, nor by root.
writeFileSync(join(scratch, "file"), "");
const unwritable = { XDG_CACHE_HOME: join(scratch, "file", "cache") };

test("the cache root follows XDG_CACHE_HOME, then the platform", () => {
  assert.equal(cacheRoot({ XDG_CACHE_HOME: "/x" }, "win32"), "/x");
  assert.equal(cacheRoot({ LOCALAPPDATA: "C:\\L" }, "win32"), "C:\\L");
  assert.equal(cacheRoot({}, "win32"), join(homedir(), "AppData", "Local"));
  assert.equal(cacheRoot({}, "darwin"), join(homedir(), "Library", "Caches"));
  assert.equal(cacheRoot({}, "linux"), join(homedir(), ".cache"));
});

test("the first call writes the pinned English data into the cache; a corrupt file is replaced", async () => {
  const root = join(scratch, "cache");
  const folder = await prepareTessdata({ XDG_CACHE_HOME: root });
  assert.equal(folder, join(root, "groveconvert", "tessdata", ENGLISH_TESSDATA_SHA256));
  const file = join(folder, "eng.traineddata");
  assert.equal(sha(file), ENGLISH_TESSDATA_SHA256);
  writeFileSync(file, "corrupt");
  assert.equal(await prepareTessdata({ XDG_CACHE_HOME: root }), folder);
  assert.equal(sha(file), ENGLISH_TESSDATA_SHA256);
});

test("an unwritable cache root falls back to one fixed temporary folder, reused", async () => {
  const temp = mkdtempSync(join(scratch, "temp-"));
  const folder = await prepareTessdata(unwritable, temp);
  assert.equal(folder, fallbackFolder(temp));
  assert.equal(sha(join(folder, "eng.traineddata")), ENGLISH_TESSDATA_SHA256);
  assert.equal(await prepareTessdata(unwritable, temp), folder);
  assert.equal(await prepareTessdata(unwritable, temp), folder);
  assert.deepEqual(readdirSync(temp), [folder.slice(temp.length + 1)]);
  assert.deepEqual(readdirSync(folder), ["eng.traineddata"]);
});

test("a fallback folder others can write is refused", {
  skip: typeof process.getuid === "function" ? false : "no POSIX ownership on this platform",
}, async () => {
  const temp = mkdtempSync(join(scratch, "temp-"));
  mkdirSync(fallbackFolder(temp));
  chmodSync(fallbackFolder(temp), 0o777);
  await assert.rejects(
    prepareTessdata(unwritable, temp),
    (e: { code?: string; message?: string }) =>
      e.code === "unavailable" && /not private/.test(e.message ?? ""),
  );
});

test("when neither the cache nor the temporary directory can be written, it is unavailable", async () => {
  await assert.rejects(
    prepareTessdata(unwritable, join(scratch, "file", "temp")),
    (e: { code?: string; message?: string }) =>
      e.code === "unavailable" && /could not be written/.test(e.message ?? ""),
  );
});

test("bundledTessdata gives a folder with the pinned data and is memoised", async () => {
  const first = await bundledTessdata();
  assert.equal(sha(join(first, "eng.traineddata")), ENGLISH_TESSDATA_SHA256);
  assert.equal(await bundledTessdata(), first);
});
