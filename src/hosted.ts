import type { Retention } from "./document.ts";
import { setTimeout as delay } from "node:timers/promises";
import type { ConverterInput, Estimate, PriceQuote } from "./converter.ts";
import { pdfConverter } from "./converters/pdf.ts";
import { ConvertError } from "./errors.ts";
import { type PriceEntry, priceFor } from "./prices.ts";

export interface HostedOptions {
  /** Name of the environment variable holding the key. */
  keyEnv: string;
  /** fetch used for every request; defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Retention terms for requests. Context.dev and Jina Reader default to provider terms, vision to zero. Mistral requires explicit provider terms. */
  retention?: Retention;
}

/** A conventional environment variable name: upper case, digits and `_`. */
const conventionalName = /^[A-Z][A-Z0-9_]*$/;

/**
 * How errors refer to `keyEnv`: its name when it is a conventional variable name, else a phrase.
 * A value of another shape may be a key passed by mistake, so it is never echoed.
 */
export function keyEnvLabel(keyEnv: string): string {
  return conventionalName.test(keyEnv) ? keyEnv : "the given keyEnv";
}

/** `{ keyEnv }` for `details` when the name is conventional, else nothing. */
function keyEnvDetail(keyEnv: string): { keyEnv?: string } {
  return conventionalName.test(keyEnv) ? { keyEnv } : {};
}

/** Reads the key from the environment; the value goes nowhere but the return. */
export function readKey(converter: string, keyEnv: string): string {
  const key = process.env[keyEnv];
  if (key === undefined || key === "") {
    throw new ConvertError(
      "credential_missing",
      conventionalName.test(keyEnv)
        ? `${converter} needs a key in the environment variable ${keyEnv}, which is not set`
        : `${converter} needs a key in an environment variable, and the given keyEnv is not a set environment variable`,
      { converter, ...keyEnvDetail(keyEnv) },
    );
  }
  return key;
}

/** Checks the variable name given at construction. */
export function checkKeyEnv(converter: string, keyEnv: unknown): string {
  if (typeof keyEnv !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyEnv)) {
    throw new ConvertError(
      "credential_missing",
      `${converter} needs keyEnv, the name of the environment variable that holds its key`,
      { converter },
    );
  }
  return keyEnv;
}

/** Checks the retention given at construction; absent means "zero". */
export function checkRetention(converter: string, value: unknown): Retention {
  if (value === undefined) return "zero";
  if (value === "zero" || value === "provider-terms") return value;
  throw new ConvertError(
    "invalid_input",
    `${converter} retention must be "zero" or "provider-terms"`,
    { converter, option: "retention" },
  );
}

export function providerTerms(converter: string, value: unknown): "provider-terms" {
  if (value === undefined || value === "provider-terms") return "provider-terms";
  throw new ConvertError(
    "invalid_input",
    `${converter} supports only retention: "provider-terms"`,
    { converter, option: "retention" },
  );
}

export function redact(text: string, key: string): string {
  return key === "" ? text : text.split(key).join("[redacted]");
}

/** What an SDK error says about the HTTP reply: its status and body, when it has them. */
export interface HostedReply {
  status?: number;
  body?: string;
}

/** Maps a failed reply to a specific error, or returns undefined to keep the default. */
export type ReplyClassifier = (reply: HostedReply) => ConvertError | undefined;

/**
 * Turns anything an SDK threw into a `ConvertError` with the key removed and no cause kept.
 * A 401 or 403 says the service refused the key named by `keyEnv`; `classify` maps other
 * replies it recognises; the rest become `convert_failed`.
 */
export function hostedFailure(
  converter: string,
  key: string,
  keyEnv: string,
  e: unknown,
  classify?: ReplyClassifier,
): ConvertError {
  if (e instanceof ConvertError) {
    return new ConvertError(e.code, redact(e.message, key), e.details);
  }
  const raw = e as {
    statusCode?: unknown;
    status?: unknown;
    responseBody?: unknown;
    body?: unknown;
  } | null;
  const status = [raw?.statusCode, raw?.status].find((s): s is number => typeof s === "number");
  const body = [raw?.responseBody, raw?.body].find((b): b is string => typeof b === "string");
  if (status === 401 || status === 403) {
    return new ConvertError(
      "convert_failed",
      `${converter}: the service refused the key in ${keyEnvLabel(keyEnv)} (HTTP ${status}); check that it is a valid key for this service`,
      { converter, status, reason: "credential_rejected", ...keyEnvDetail(keyEnv) },
    );
  }
  const specific = classify?.({
    ...(status === undefined ? {} : { status }),
    ...(body === undefined ? {} : { body: redact(body, key) }),
  });
  if (specific)
    return new ConvertError(specific.code, redact(specific.message, key), specific.details);
  const msg = e instanceof Error ? e.message : String(e);
  return new ConvertError(
    "convert_failed",
    redact(`${converter} request failed: ${msg}`, key),
    status === undefined ? { converter } : { converter, status },
  );
}

/** Pages of a PDF, counted, or 1 for an image. */
export async function countPages(
  input: ConverterInput,
): Promise<{ pages: number; pagesExact: boolean }> {
  if (input.mediaType === "application/pdf") {
    const e = await pdfConverter.estimate(input);
    return { pages: e.pages, pagesExact: e.pagesExact };
  }
  return { pages: 1, pagesExact: true };
}

/** pages x rate rounded to 6 decimals; "unknown" when the entry has no rate or no read date. */
export function quoteFrom(entry: PriceEntry | undefined, pages: number): PriceQuote | "unknown" {
  if (entry === undefined || entry.usdPerPage === "unknown" || entry.read === undefined) {
    return "unknown";
  }
  return {
    usd: Math.round(pages * entry.usdPerPage * 1e6) / 1e6,
    source: entry.source,
    read: entry.read,
  };
}

export function quote(converter: string, model: string, pages: number): PriceQuote | "unknown" {
  return quoteFrom(priceFor(converter, model), pages);
}

export const uploadExtensions: Readonly<Record<string, "pdf" | "docx" | "pptx" | "xlsx">> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};

export async function uploadEstimate(input: ConverterInput, provider: string): Promise<Estimate> {
  const { pages, pagesExact } =
    input.mediaType === "application/pdf"
      ? await countPages(input)
      : { pages: 1, pagesExact: false };
  return {
    mediaType: input.mediaType,
    bytes: input.bytes.byteLength,
    pages,
    pagesExact,
    calls: 1,
    price: quote(provider, "*", pages),
  };
}

export function dataUrl(mediaType: string, bytes: Uint8Array): string {
  return `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
}

/**
 * Whether to send a request again. A 429 refuses it before any work. A 503 may come after an upload
 * was taken and charged, so only a request that reads is repeated then.
 */
const repeatable = (status: number, method: string): boolean =>
  status === 429 || (status === 503 && method === "GET");

/** Times one request is sent again after such a reply. */
const RETRIES = 3;

/** Milliseconds a `Retry-After` header asks for, as seconds or a date. */
export function retryAfter(header: string | null | undefined): number | undefined {
  if (!header) return undefined;
  const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

/** Aborts when the call's time is up or its caller cancels it. */
export function deadlineOf(input: ConverterInput): AbortSignal {
  const timeout = AbortSignal.timeout(input.limits.timeoutMs);
  return input.signal ? AbortSignal.any([timeout, input.signal]) : timeout;
}

/**
 * The fetch every hosted request of one call goes through. It stops at the call's deadline and, when the
 * service is busy, sends the request again after the time `Retry-After` names, or
 * half a second that doubles each time, as long as that leaves time before the deadline.
 */
export function hostedFetch(
  input: ConverterInput,
  send: typeof fetch = globalThis.fetch,
  deadline: AbortSignal = deadlineOf(input),
): typeof fetch {
  const end = Date.now() + input.limits.timeoutMs;
  return async (resource, init) => {
    const signal = AbortSignal.any([
      deadline,
      ...(init?.signal ? [init.signal] : []),
      ...(resource instanceof Request ? [resource.signal] : []),
    ]);
    const method = (
      init?.method ?? (resource instanceof Request ? resource.method : "GET")
    ).toUpperCase();
    // A stream can be read only once.
    const once = init?.body instanceof ReadableStream;
    for (let sent = 0; ; sent++) {
      signal.throwIfAborted();
      const again = resource instanceof Request ? resource.clone() : resource;
      const reply = await send(again, { ...init, signal });
      if (!repeatable(reply.status, method) || once || sent === RETRIES) return reply;
      const wait = retryAfter(reply.headers?.get("retry-after")) ?? 500 * 2 ** sent;
      if (Date.now() + wait >= end) return reply;
      await reply.body?.cancel().catch(() => {});
      await delay(wait, undefined, { signal });
    }
  };
}
