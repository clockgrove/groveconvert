import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  acceptedMediaTypes,
  checkOutcome,
  coverageProblems,
  type Manifest,
  type ManifestEntry,
  type Outcome,
  validateManifest,
} from "../corpus/check.ts";
import { cacheDir, insideRepository, verifyBytes } from "../corpus/run.ts";
import { ConvertError } from "../src/errors.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";

function entry(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "pdf-sample",
    name: "sample.pdf",
    mediaType: "application/pdf",
    url: `https://raw.githubusercontent.com/o/r/${commit}/sample.pdf`,
    source: "Somewhere",
    license: "MIT",
    sha256: "a".repeat(64),
    size: 1000,
    variants: ["born-digital-pdf"],
    expect: { converts: true, phrases: ["hello"], anchors: ["page"] },
    ...patch,
  };
}

function problems(patch: Record<string, unknown>): string[] {
  return validateManifest({ files: [entry(patch)] });
}

test("validateManifest accepts a good entry and rejects non-manifests", () => {
  assert.deepEqual(problems({}), []);
  assert.notDeepEqual(validateManifest(null), []);
  assert.notDeepEqual(validateManifest({}), []);
  assert.notDeepEqual(validateManifest({ files: [], extra: 1 }), []);
});

test("validateManifest names each kind of bad entry", () => {
  const bad: Array<[Record<string, unknown>, RegExp]> = [
    [{ id: "Bad_Id" }, /kebab-case/],
    [{ url: `http://raw.githubusercontent.com/o/r/${commit}/f` }, /https/],
    [{ url: "https://raw.githubusercontent.com/o/r/main/f" }, /40-hex/],
    [{ license: "GPL-3.0" }, /license/],
    [{ sha256: "ABC" }, /sha256/],
    [{ size: 0 }, /size/],
    [{ truncateTo: 1000 }, /truncateTo/],
    [{ truncateTo: 0 }, /truncateTo/],
    [{ timeoutMs: -1 }, /timeoutMs/],
    [{ mediaType: "application/x-not-a-type" }, /mediaType/],
    [{ variants: ["nope"] }, /unknown variant/],
    [{ variants: ["corrupt", "corrupt"] }, /duplicate variant/],
    [{ extra: true }, /unknown key/],
    [{ expect: { converts: true, phrases: [], anchors: [] } }, /phrases/],
    [{ expect: { converts: true, phrases: ["a"], anchors: ["bogus"] } }, /anchors/],
    [{ expect: { converts: true, phrases: ["a"], anchors: [], pages: 0 } }, /pages/],
    [
      { expect: { converts: true, phrases: ["a"], anchors: ["sheet"] } },
      /expect.sheets is required/,
    ],
    [{ expect: { converts: false, error: "nope" } }, /expect.error/],
    [{ expect: { converts: false, error: "input_refused", limit: "nope" } }, /expect.limit/],
    [{ expect: { converts: false, error: "input_refused", phrases: [] } }, /unknown key/],
  ];
  for (const [patch, pattern] of bad) {
    assert.match(problems(patch).join("\n"), pattern, JSON.stringify(patch));
  }
});

test("validateManifest accepts optional fields and the error expectation", () => {
  assert.deepEqual(problems({ truncateTo: 10, timeoutMs: 5000, variants: [] }), []);
  assert.deepEqual(
    problems({ expect: { converts: false, error: "input_refused", limit: "timeoutMs" } }),
    [],
  );
  assert.deepEqual(
    problems({ expect: { converts: true, text: false, phrases: [], anchors: [] } }),
    [],
  );
});

test("validateManifest checks expectWithPeer as a converting expectation", () => {
  const unavailable = { converts: false, error: "unavailable" };
  const converts = { converts: true, text: false, phrases: [], anchors: ["page"] };
  assert.deepEqual(problems({ expect: unavailable, expectWithPeer: converts }), []);
  assert.match(
    problems({ expect: unavailable, expectWithPeer: unavailable }).join("\n"),
    /expectWithPeer\.converts must be true/,
  );
  assert.match(
    problems({ expectWithPeer: { ...converts, anchors: ["nope"] } }).join("\n"),
    /expectWithPeer\.anchors must be an array/,
  );
});

test("validateManifest rejects duplicate ids", () => {
  assert.match(validateManifest({ files: [entry(), entry()] }).join("\n"), /duplicate id/);
});

test("coverageProblems lists uncovered media types and variants", () => {
  const manifest = { files: [entry()] } as unknown as Manifest;
  const found = coverageProblems(manifest);
  assert.ok(found.includes("no entry for media type text/csv"));
  assert.ok(found.includes("no entry for variant corrupt"));
  assert.ok(!found.some((p) => p.includes("application/pdf")));
  assert.ok(acceptedMediaTypes().includes("application/pdf"));
});

function doc(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    markdown: "Hello   world\nsecond line",
    metadata: { mediaType: "application/pdf", pageCount: 2 },
    anchors: [{ id: "p1", page: 1 }],
    segments: [{ start: 0, end: 5, anchors: ["p1"] }],
    assets: [],
    warnings: [],
    producer: { name: "x", version: "1", converter: "c", leavesMachine: false },
    ...patch,
  };
}

function subject(expect: Record<string, unknown> = {}): ManifestEntry {
  return entry({
    expect: { converts: true, phrases: ["Hello world"], anchors: ["page"], ...expect },
  }) as unknown as ManifestEntry;
}

function converted(document: unknown): Outcome {
  return { ok: true, document, elapsedMs: 1 };
}

function failed(error: unknown): Outcome {
  return { ok: false, error, elapsedMs: 1 };
}

function check(document: unknown, expect: Record<string, unknown> = {}): string {
  return checkOutcome(subject(expect), converted(document), 1000).join("\n");
}

test("checkOutcome passes a document that meets the expectation", () => {
  assert.deepEqual(checkOutcome(subject({ pages: 2 }), converted(doc()), 1000), []);
});

test("checkOutcome holds an entry with expectWithPeer to the outcome for the peers present", () => {
  const image = entry({
    expect: { converts: false, error: "unavailable" },
    expectWithPeer: { converts: true, text: false, phrases: [], anchors: ["page"] },
  }) as unknown as ManifestEntry;
  const refused = failed(new ConvertError("unavailable", "no LiteParse peer"));
  const document = converted(doc({ markdown: "", segments: [] }));
  assert.deepEqual(checkOutcome(image, refused, 1000, false), []);
  assert.deepEqual(checkOutcome(image, refused, 1000), []);
  assert.match(checkOutcome(image, document, 1000, false).join("\n"), /expected unavailable/);
  assert.deepEqual(checkOutcome(image, document, 1000, true), []);
  assert.match(checkOutcome(image, refused, 1000, true).join("\n"), /failed with unavailable/);
  assert.deepEqual(checkOutcome(subject(), converted(doc()), 1000, true), []);
});

test("checkOutcome reports content misses", () => {
  assert.match(check(doc({ markdown: "  \n" }), { phrases: [] }), /empty markdown/);
  assert.deepEqual(
    checkOutcome(
      subject({ text: false, phrases: [], anchors: [] }),
      converted(doc({ markdown: "", segments: [] })),
      1000,
    ),
    [],
  );
  assert.match(check(doc()), /^$/);
  assert.match(check(doc(), { phrases: ["absent text"] }), /missing phrase "absent text"/);
  assert.match(check(doc(), { anchors: ["slide"] }), /no slide anchor/);
});

test("checkOutcome reports anchors out of range", () => {
  const page = doc({ anchors: [{ id: "p9", page: 3 }], segments: [] });
  assert.match(check(page), /anchor p9: page 3 beyond 2/);
  const noCount = doc({
    metadata: { mediaType: "application/pdf" },
    anchors: [{ id: "p9", page: 3 }],
    segments: [],
  });
  assert.match(check(noCount, { pages: 2 }), /anchor p9: page 3 beyond 2/);
  const slide = doc({ anchors: [{ id: "s5", slide: 5 }], segments: [] });
  assert.match(check(slide, { anchors: ["slide"] }), /anchor s5: slide 5 beyond 2/);
  const slideNoCount = doc({
    metadata: { mediaType: "application/pdf" },
    anchors: [{ id: "s5", slide: 5 }],
    segments: [],
  });
  assert.match(
    check(slideNoCount, { anchors: ["slide"], slides: 4 }),
    /anchor s5: slide 5 beyond 4/,
  );
  const time = doc({ anchors: [{ id: "t1", startS: 1, endS: 99 }], segments: [] });
  assert.match(
    check(time, { anchors: ["time"], durationS: 10 }),
    /anchor t1: .*beyond duration 10/,
  );
  const backwards = doc({ anchors: [{ id: "t2", startS: 5, endS: 1 }], segments: [] });
  assert.match(check(backwards, { anchors: ["time"] }), /anchor t2/);
  const sheet = doc({ anchors: [{ id: "h1", sheet: "Other", range: "A1:C10" }], segments: [] });
  assert.match(
    check(sheet, { anchors: ["sheet"], sheets: ["Budget"] }),
    /anchor h1: sheet "Other"/,
  );
  const range = doc({ anchors: [{ id: "h2", sheet: "Budget", range: "$A$1:C" }], segments: [] });
  assert.match(check(range, { anchors: ["sheet"], sheets: ["Budget"] }), /anchor h2: range/);
  const good = doc({ anchors: [{ id: "h3", sheet: "Budget", range: "$A$1:C10" }], segments: [] });
  assert.equal(check(good, { anchors: ["sheet"], sheets: ["Budget"] }), "");
});

test("checkOutcome reports bad segments", () => {
  const far = doc({ segments: [{ start: 0, end: 9999, anchors: ["p1"] }] });
  assert.match(check(far), /segment 0: range 0-9999/);
  const unknown = doc({ segments: [{ start: 0, end: 5, anchors: ["nope"] }] });
  assert.match(check(unknown), /segment 0: unknown anchor nope/);
});

test("checkOutcome checks children with their own page count", () => {
  const child = doc({ anchors: [{ id: "c1", page: 5 }], segments: [] });
  assert.match(check(doc({ children: [child] })), /child 0: anchor c1: page 5 beyond 2/);
  const nested = doc({ children: [doc({ children: [child] })] });
  assert.match(check(nested), /child 0 > child 0: anchor c1: page 5 beyond 2/);
});

test("checkOutcome reports a schema-invalid document", () => {
  assert.match(check({ markdown: "Hello world" }), /invalid against the schema: /);
  assert.match(check("nonsense"), /invalid against the schema: /);
});

test("checkOutcome classifies failures", () => {
  const hung = new ConvertError("input_refused", "too slow", { limit: "timeoutMs" });
  assert.deepEqual(checkOutcome(subject(), failed(hung), 1000), ["hung past 1000 ms"]);
  const other = new ConvertError("convert_failed", "boom");
  assert.deepEqual(checkOutcome(subject(), failed(other), 1000), [
    "failed with convert_failed: boom",
  ]);
  assert.deepEqual(checkOutcome(subject(), failed(new TypeError("bad")), 1000), ["crashed: bad"]);
});

test("checkOutcome checks expected errors", () => {
  const expectError = entry({
    expect: { converts: false, error: "input_refused", limit: "maxBytes" },
  }) as unknown as ManifestEntry;
  const refused = new ConvertError("input_refused", "big", { limit: "maxBytes" });
  assert.deepEqual(checkOutcome(expectError, failed(refused), 1000), []);
  assert.deepEqual(checkOutcome(expectError, converted(doc()), 1000), [
    "converted, expected input_refused",
  ]);
  const wrong = new ConvertError("convert_failed", "broken");
  assert.deepEqual(checkOutcome(expectError, failed(wrong), 1000), [
    "failed with convert_failed (broken), expected input_refused",
  ]);
  const wrongLimit = new ConvertError("input_refused", "slow", { limit: "timeoutMs" });
  assert.equal(checkOutcome(expectError, failed(wrongLimit), 1000).length, 1);
  assert.match(checkOutcome(expectError, failed(new Error("oops")), 1000).join(), /crashed: oops/);
});

test("corpus/manifest.json is valid and covers every media type and variant", () => {
  const path = new URL("../corpus/manifest.json", import.meta.url);
  const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
  assert.deepEqual(validateManifest(manifest), []);
  assert.deepEqual(coverageProblems(manifest as Manifest), []);
});

test("the corpus cache lies outside the repository and files are verified by sha256 and size", () => {
  assert.equal(cacheDir({ GROVECONVERT_CORPUS_CACHE: "/c/corpus" }), resolve("/c/corpus"));
  assert.equal(cacheDir({ XDG_CACHE_HOME: "/x" }), resolve("/x", "groveconvert", "corpus"));
  assert.equal(insideRepository("/repo/corpus/cache", "/repo"), true);
  assert.equal(insideRepository("/repo", "/repo"), true);
  assert.equal(insideRepository("/repo-cache", "/repo"), false);
  assert.equal(insideRepository("/home/me/.cache/groveconvert/corpus", "/repo"), false);
  const bytes = new TextEncoder().encode("abc");
  const sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  const file = { ...entry({ sha256, size: 3 }) } as unknown as ManifestEntry;
  assert.equal(verifyBytes(file, bytes), undefined);
  assert.equal(verifyBytes({ ...file, size: 4 }, bytes), "size mismatch: got 3");
  assert.match(
    verifyBytes(file, new TextEncoder().encode("abd")) ?? "",
    /^sha256 mismatch: got [0-9a-f]{64}$/,
  );
});
