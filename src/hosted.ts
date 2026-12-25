import type { Retention } from "./document.ts";
import type { ConverterInput, Estimate, PriceQuote } from "./converter.ts";
import { pdfConverter } from "./converters/pdf.ts";
import { ConvertError } from "./errors.ts";
import { type PriceEntry, priceFor } from "./prices.ts";
import { keyEnvDetail, keyEnvLabel, patientFetch, redact } from "./service.ts";

export { checkKeyEnv, keyEnvLabel, readKey, redact, retryAfter } from "./service.ts";

export interface HostedOptions {
  /** Name of the environment variable holding the key. */
  keyEnv: string;
  /** fetch used for every request; defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Retention terms for requests. Context.dev and Jina Reader default to provider terms, vision to zero. Mistral requires explicit provider terms. */
  retention?: Retention;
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

/** What an SDK error says about the HTTP reply: its status and body, when it has them. */
export interface HostedReply {
  status?: number;
  body?: string;
}

/** Maps a failed reply to a specific error, or returns undefined to keep the default. */
export type ReplyClassifier = (reply: HostedReply) => ConvertError | undefined;

/** The message in a reply such as Cloudflare's, `{ "errors": [{ "message": "…" }] }`, which the SDKs do not read. */
function saidIn(body: string | undefined): string | undefined {
  try {
    const said = (JSON.parse(body ?? "") as { errors?: { message?: unknown }[] } | null)
      ?.errors?.[0]?.message;
    return typeof said === "string" && said.trim() !== "" ? said : undefined;
  } catch {
    return undefined;
  }
}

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
  const said = saidIn(body) ?? (e instanceof Error ? e.message : String(e));
  // Over HTTP/2 a reply has no status text, which leaves an SDK's message empty.
  const msg = said || (status === undefined ? "no reason given" : `HTTP ${status}`);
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

/** Aborts when the call's time is up or its caller cancels it. */
export function deadlineOf(input: ConverterInput): AbortSignal {
  const timeout = AbortSignal.timeout(input.limits.timeoutMs);
  return input.signal ? AbortSignal.any([timeout, input.signal]) : timeout;
}

/** The fetch that every hosted request of one conversion goes through: `patientFetch`, up to the call's deadline. */
export function hostedFetch(
  input: ConverterInput,
  send: typeof fetch = globalThis.fetch,
  deadline: AbortSignal = deadlineOf(input),
): typeof fetch {
  return patientFetch(send, input.limits.timeoutMs, deadline);
}
