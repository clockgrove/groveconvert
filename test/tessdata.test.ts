import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  bundledTessdata,
  cacheRoot,
  ENGLISH_TESSDATA_SHA256,
  prepareTessdata,
} from "../src/tessdata.ts";

const scratch = mkdtempSync(join(tmpdir(), "tessdata-test-"));
after(() => {
  chmodSync(join(scratch, "locked"), 0o700);
  rmSync(scratch, { recursive: true, force: true });
});

const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
mkdirSync(join(scratch, "locked"));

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

test("an unwritable cache root falls back to a temporary folder", async (t) => {
  const locked = join(scratch, "locked");
  chmodSync(locked, 0o500);
  t.after(() => chmodSync(locked, 0o700));
  const folder = await prepareTessdata({ XDG_CACHE_HOME: join(locked, "cache") });
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  assert.ok(folder.startsWith(join(tmpdir(), "groveconvert-tessdata-")));
  assert.equal(sha(join(folder, "eng.traineddata")), ENGLISH_TESSDATA_SHA256);
});

test("bundledTessdata gives a folder with the pinned data and is memoised", async () => {
  const first = await bundledTessdata();
  assert.equal(sha(join(first, "eng.traineddata")), ENGLISH_TESSDATA_SHA256);
  assert.equal(await bundledTessdata(), first);
});
