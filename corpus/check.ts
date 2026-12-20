import { builtinConverters } from "../src/converters/index.ts";
import { type ErrorCode, ConvertError, errorCodes } from "../src/errors.ts";
import { defaultLimits, type Limits } from "../src/limits.ts";
import { canonicalDocumentSchema } from "../src/schema.ts";
import { compileValidator } from "../test/support/json-schema.ts";

/** A property of a real-world file that the corpus must cover. */
export type Variant =
  | "born-digital-pdf"
  | "scanned-pdf"
  | "tracked-changes"
  | "comments"
  | "merged-cells"
  | "large-sheet"
  | "embedded-images"
  | "non-latin"
  | "right-to-left"
  | "nested-attachments"
  | "password-protected"
  | "truncated"
  | "corrupt";

/** The kind of an anchor, by the key that locates it. */
export type AnchorKind = "page" | "section" | "time" | "sheet" | "slide" | "fragment";

/** What a file that converts must produce. */
export interface ConvertExpectation {
  converts: true;
  /** Whether the markdown must be non-empty; default true. */
  text?: boolean;
  phrases: string[];
  anchors: AnchorKind[];
  pages?: number;
  slides?: number;
  sheets?: string[];
  durationS?: number;
}

/** What a file that must be refused or fail has to raise. */
export interface ErrorExpectation {
  converts: false;
  error: ErrorCode;
  limit?: keyof Limits;
}

/** The stated outcome for a corpus file. */
export type Expectation = ConvertExpectation | ErrorExpectation;

/** One corpus file. */
export interface ManifestEntry {
  id: string;
  name: string;
  mediaType: string;
  url: string;
  source: string;
  license: string;
  sha256: string;
  size: number;
  variants: Variant[];
  truncateTo?: number;
  timeoutMs?: number;
  /** The outcome when no LiteParse peer is installed, or always when `expectWithPeer` is absent. */
  expect: Expectation;
  /** The outcome when a LiteParse peer is installed, for a file only LiteParse converts. */
  expectWithPeer?: ConvertExpectation;
}

/** The corpus manifest. */
export interface Manifest {
  files: ManifestEntry[];
}

/** The result of converting one corpus file. */
export type Outcome =
  | { ok: true; document: unknown; elapsedMs: number }
  | { ok: false; error: unknown; elapsedMs: number };

/** Licences a corpus file may carry. */
export const licenses: readonly string[] = [
  "Apache-2.0",
  "MIT",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "CC-BY-4.0",
  "CC-BY-SA-4.0",
  "PDDL-1.0",
  "ODC-By-1.0",
  "LicenseRef-Public-Domain",
];

/** Every variant the corpus must cover. */
export const variants: readonly Variant[] = [
  "born-digital-pdf",
  "scanned-pdf",
  "tracked-changes",
  "comments",
  "merged-cells",
  "large-sheet",
  "embedded-images",
  "non-latin",
  "right-to-left",
  "nested-attachments",
  "password-protected",
  "truncated",
  "corrupt",
];

const anchorKinds: readonly AnchorKind[] = [
  "page",
  "section",
  "time",
  "sheet",
  "slide",
  "fragment",
];

/** Media types some built-in converter accepts. */
export function acceptedMediaTypes(): string[] {
  return [...new Set(builtinConverters.flatMap((c) => c.accepts))];
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isPosInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

function isStr(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

function unknownKeys(o: Obj, allowed: readonly string[], where: string, out: string[]): void {
  for (const key of Object.keys(o)) {
    if (!allowed.includes(key)) out.push(`${where}: unknown key "${key}"`);
  }
}

function validateUrl(url: unknown, where: string, out: string[]): void {
  if (!isStr(url)) {
    out.push(`${where}: url must be a non-empty string`);
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    out.push(`${where}: url is not a valid URL`);
    return;
  }
  if (parsed.protocol !== "https:") out.push(`${where}: url must be https`);
  if (!/(^|[/@])[0-9a-f]{40}([/?#]|$)/.test(parsed.pathname + parsed.search)) {
    out.push(`${where}: url must contain a 40-hex commit segment`);
  }
}

function validateExpect(expect: unknown, where: string, out: string[], key = "expect"): void {
  if (!isObj(expect)) {
    out.push(`${where}: ${key} must be an object`);
    return;
  }
  if (expect.converts === false) {
    unknownKeys(expect, ["converts", "error", "limit"], `${where}.${key}`, out);
    if (
      typeof expect.error !== "string" ||
      !(errorCodes as readonly string[]).includes(expect.error)
    ) {
      out.push(`${where}: ${key}.error must be one of ${errorCodes.join(", ")}`);
    }
    if (
      expect.limit !== undefined &&
      !(typeof expect.limit === "string" && Object.hasOwn(defaultLimits, expect.limit))
    ) {
      out.push(`${where}: ${key}.limit must be a key of the limits`);
    }
    return;
  }
  if (expect.converts !== true) {
    out.push(`${where}: ${key}.converts must be true or false`);
    return;
  }
  unknownKeys(
    expect,
    ["converts", "text", "phrases", "anchors", "pages", "slides", "sheets", "durationS"],
    `${where}.${key}`,
    out,
  );
  if (expect.text !== undefined && typeof expect.text !== "boolean") {
    out.push(`${where}: ${key}.text must be a boolean`);
  }
  if (!Array.isArray(expect.phrases) || !expect.phrases.every(isStr)) {
    out.push(`${where}: ${key}.phrases must be an array of non-empty strings`);
  } else if (expect.phrases.length === 0 && expect.text !== false) {
    out.push(`${where}: ${key}.phrases may be empty only when text is false`);
  }
  if (
    !Array.isArray(expect.anchors) ||
    !expect.anchors.every((k) => anchorKinds.includes(k as AnchorKind))
  ) {
    out.push(`${where}: ${key}.anchors must be an array of ${anchorKinds.join(", ")}`);
  }
  for (const count of ["pages", "slides"]) {
    if (expect[count] !== undefined && !isPosInt(expect[count])) {
      out.push(`${where}: ${key}.${count} must be a positive integer`);
    }
  }
  if (
    expect.sheets !== undefined &&
    !(Array.isArray(expect.sheets) && expect.sheets.every((s) => typeof s === "string"))
  ) {
    out.push(`${where}: ${key}.sheets must be an array of strings`);
  } else if (
    Array.isArray(expect.anchors) &&
    expect.anchors.includes("sheet") &&
    expect.sheets === undefined
  ) {
    out.push(`${where}: ${key}.sheets is required when sheet anchors are expected`);
  }
  if (
    expect.durationS !== undefined &&
    !(typeof expect.durationS === "number" && expect.durationS > 0)
  ) {
    out.push(`${where}: ${key}.durationS must be a positive number`);
  }
}

function validateEntry(entry: unknown, index: number, ids: Set<string>, out: string[]): void {
  if (!isObj(entry)) {
    out.push(`files[${index}]: must be an object`);
    return;
  }
  const where = typeof entry.id === "string" ? entry.id : `files[${index}]`;
  unknownKeys(
    entry,
    [
      "id",
      "name",
      "mediaType",
      "url",
      "source",
      "license",
      "sha256",
      "size",
      "variants",
      "truncateTo",
      "timeoutMs",
      "expect",
      "expectWithPeer",
    ],
    where,
    out,
  );
  if (typeof entry.id !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(entry.id)) {
    out.push(`${where}: id must be lowercase kebab-case`);
  } else if (ids.has(entry.id)) {
    out.push(`${where}: duplicate id`);
  } else {
    ids.add(entry.id);
  }
  for (const key of ["name", "source"]) {
    if (!isStr(entry[key])) out.push(`${where}: ${key} must be a non-empty string`);
  }
  validateUrl(entry.url, where, out);
  if (typeof entry.license !== "string" || !licenses.includes(entry.license)) {
    out.push(`${where}: license must be one of ${licenses.join(", ")}`);
  }
  if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
    out.push(`${where}: sha256 must be 64 lowercase hex characters`);
  }
  if (!isPosInt(entry.size)) out.push(`${where}: size must be a positive integer`);
  if (entry.truncateTo !== undefined) {
    const size = entry.size;
    if (!isPosInt(entry.truncateTo) || (isPosInt(size) && entry.truncateTo >= size)) {
      out.push(`${where}: truncateTo must be an integer between 0 and size`);
    }
  }
  if (entry.timeoutMs !== undefined && !isPosInt(entry.timeoutMs)) {
    out.push(`${where}: timeoutMs must be a positive integer`);
  }
  if (typeof entry.mediaType !== "string" || !acceptedMediaTypes().includes(entry.mediaType)) {
    out.push(`${where}: mediaType is not accepted by any built-in converter`);
  }
  if (!Array.isArray(entry.variants)) {
    out.push(`${where}: variants must be an array`);
  } else {
    const seen = new Set<unknown>();
    for (const v of entry.variants) {
      if (!variants.includes(v as Variant)) out.push(`${where}: unknown variant ${String(v)}`);
      else if (seen.has(v)) out.push(`${where}: duplicate variant ${String(v)}`);
      seen.add(v);
    }
  }
  validateExpect(entry.expect, where, out);
  if (entry.expectWithPeer !== undefined) {
    if (isObj(entry.expectWithPeer) && entry.expectWithPeer.converts !== true) {
      out.push(`${where}: expectWithPeer.converts must be true`);
    } else {
      validateExpect(entry.expectWithPeer, where, out, "expectWithPeer");
    }
  }
}

/** Every problem with a manifest value, `[]` when it is valid. */
export function validateManifest(value: unknown): string[] {
  if (!isObj(value) || !Array.isArray(value.files))
    return ["manifest must be an object with a files array"];
  const out: string[] = [];
  unknownKeys(value, ["files"], "manifest", out);
  const ids = new Set<string>();
  value.files.forEach((entry, i) => {
    validateEntry(entry, i, ids, out);
  });
  return out;
}

/** Accepted media types and variants that no manifest entry covers. */
export function coverageProblems(manifest: Manifest): string[] {
  const out: string[] = [];
  const mediaTypes = new Set(manifest.files.map((f) => f.mediaType));
  for (const type of acceptedMediaTypes()) {
    if (!mediaTypes.has(type)) out.push(`no entry for media type ${type}`);
  }
  const covered = new Set(manifest.files.flatMap((f) => f.variants));
  for (const variant of variants) {
    if (!covered.has(variant)) out.push(`no entry for variant ${variant}`);
  }
  return out;
}

let schemaCheck: ((value: unknown) => string[]) | undefined;

function schemaProblems(document: unknown): string[] {
  schemaCheck ??= compileValidator(canonicalDocumentSchema);
  return schemaCheck(document)
    .slice(0, 5)
    .map((e) => `invalid against the schema: ${e}`);
}

function collapse(s: string): string {
  return s.replace(/\s+/g, " ");
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function anchorKind(a: Obj): AnchorKind | undefined {
  if ("page" in a) return "page";
  if ("section" in a) return "section";
  if ("startS" in a) return "time";
  if ("sheet" in a) return "sheet";
  if ("slide" in a) return "slide";
  if ("fragment" in a) return "fragment";
  return undefined;
}

const a1Range = /^\$?[A-Za-z]{1,3}\$?\d+(:\$?[A-Za-z]{1,3}\$?\d+)?$/;

/** Range checks on anchors and segments of one document; `bounds` apply to the top level only; pages and slides never pass `metadata.pageCount`. */
function structureProblems(doc: Obj, bounds: Partial<ConvertExpectation>): string[] {
  const out: string[] = [];
  const metadata = isObj(doc.metadata) ? doc.metadata : {};
  const pageCount = isPosInt(metadata.pageCount) ? metadata.pageCount : undefined;
  const ids = new Set<string>();
  const anchors = Array.isArray(doc.anchors) ? doc.anchors : [];
  for (const raw of anchors) {
    if (!isObj(raw)) continue;
    const id = String(raw.id);
    ids.add(id);
    const label = `anchor ${id}`;
    const kind = anchorKind(raw);
    if (kind === "page" || kind === "slide") {
      const value = raw[kind];
      const max = Math.min(
        pageCount ?? Infinity,
        (kind === "page" ? bounds.pages : bounds.slides) ?? Infinity,
      );
      if (!isNum(value) || !Number.isInteger(value) || value < 1) {
        out.push(`${label}: ${kind} ${String(value)} is not an integer >= 1`);
      } else if (value > max) {
        out.push(`${label}: ${kind} ${value} beyond ${max}`);
      }
    } else if (kind === "sheet") {
      if (bounds.sheets && !bounds.sheets.includes(String(raw.sheet))) {
        out.push(`${label}: sheet "${String(raw.sheet)}" not among ${bounds.sheets.join(", ")}`);
      }
      if (typeof raw.range !== "string" || !a1Range.test(raw.range)) {
        out.push(`${label}: range ${String(raw.range)} is not A1 notation`);
      }
    } else if (kind === "time") {
      const { startS, endS } = raw;
      if (!isNum(startS) || !isNum(endS) || startS < 0 || startS > endS) {
        out.push(`${label}: time ${String(startS)}-${String(endS)} is not 0 <= start <= end`);
      } else if (bounds.durationS !== undefined && endS > bounds.durationS) {
        out.push(`${label}: time ${startS}-${endS} beyond duration ${bounds.durationS}`);
      }
    }
  }
  const length = typeof doc.markdown === "string" ? doc.markdown.length : 0;
  const segments = Array.isArray(doc.segments) ? doc.segments : [];
  segments.forEach((raw, i) => {
    if (!isObj(raw)) return;
    const { start, end } = raw;
    if (!isNum(start) || !isNum(end) || start < 0 || start > end || end > length) {
      out.push(`segment ${i}: range ${String(start)}-${String(end)} outside markdown of ${length}`);
    }
    for (const ref of Array.isArray(raw.anchors) ? raw.anchors : []) {
      if (!ids.has(String(ref))) out.push(`segment ${i}: unknown anchor ${String(ref)}`);
    }
  });
  return out;
}

function documentProblems(document: unknown, expect: ConvertExpectation): string[] {
  const out = schemaProblems(document);
  if (!isObj(document)) return out.length > 0 ? out : ["document is not an object"];
  const markdown = typeof document.markdown === "string" ? document.markdown : "";
  if (expect.text !== false && markdown.trim() === "") out.push("empty markdown");
  const flat = collapse(markdown);
  for (const phrase of expect.phrases) {
    if (!flat.includes(collapse(phrase))) out.push(`missing phrase "${phrase}"`);
  }
  const anchors = Array.isArray(document.anchors) ? document.anchors : [];
  const kinds = new Set(anchors.map((a) => (isObj(a) ? anchorKind(a) : undefined)));
  for (const kind of expect.anchors) {
    if (!kinds.has(kind)) out.push(`no ${kind} anchor`);
  }
  out.push(...structureProblems(document, expect), ...childProblems(document));
  return out;
}

/** Structure problems of every attachment, at any depth, each prefixed with its path. */
function childProblems(doc: Obj, prefix = ""): string[] {
  const children = Array.isArray(doc.children) ? doc.children : [];
  return children.flatMap((child, i) => {
    if (!isObj(child)) return [];
    const path = `${prefix}child ${i}`;
    return [
      ...structureProblems(child, {}).map((reason) => `${path}: ${reason}`),
      ...childProblems(child, `${path} > `),
    ];
  });
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The reasons an outcome misses the entry's expectation, `[]` when it meets it; `peer` says whether a LiteParse peer is installed. */
export function checkOutcome(
  entry: ManifestEntry,
  outcome: Outcome,
  timeoutMs: number,
  peer = false,
): string[] {
  const expect = (peer ? entry.expectWithPeer : undefined) ?? entry.expect;
  if (outcome.ok) {
    if (!expect.converts) return [`converted, expected ${expect.error}`];
    return documentProblems(outcome.document, expect);
  }
  const error = outcome.error;
  if (!(error instanceof ConvertError)) return [`crashed: ${errorMessage(error)}`];
  if (expect.converts) {
    if (error.code === "input_refused" && error.details.limit === "timeoutMs") {
      return [`hung past ${timeoutMs} ms`];
    }
    return [`failed with ${error.code}: ${error.message}`];
  }
  if (error.code !== expect.error) {
    return [`failed with ${error.code} (${error.message}), expected ${expect.error}`];
  }
  if (expect.limit !== undefined && error.details.limit !== expect.limit) {
    return [
      `refused by limit ${String(error.details.limit)} (${error.message}), expected ${expect.limit}`,
    ];
  }
  return [];
}
