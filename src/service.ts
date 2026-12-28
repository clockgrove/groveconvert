import { setTimeout as delay } from "node:timers/promises";
import { ConvertError, type ErrorCode, type ErrorDetails } from "./errors.ts";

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
export function keyEnvDetail(keyEnv: string): { keyEnv?: string } {
  return conventionalName.test(keyEnv) ? { keyEnv } : {};
}

/** Reads the key from the environment; the value goes nowhere but the return. */
export function readKey(service: string, keyEnv: string): string {
  const key = process.env[keyEnv];
  if (key === undefined || key === "") {
    throw new ConvertError(
      "credential_missing",
      conventionalName.test(keyEnv)
        ? `${service} needs a key in the environment variable ${keyEnv}, which is not set`
        : `${service} needs a key in an environment variable, and the given keyEnv is not a set environment variable`,
      { converter: service, ...keyEnvDetail(keyEnv) },
    );
  }
  return key;
}

/** Checks the variable name given at construction. */
export function checkKeyEnv(service: string, keyEnv: unknown): string {
  if (typeof keyEnv !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyEnv)) {
    throw new ConvertError(
      "credential_missing",
      `${service} needs keyEnv, the name of the environment variable that holds its key`,
      { converter: service },
    );
  }
  return keyEnv;
}

export function redact(text: string, key: string): string {
  return key === "" ? text : text.split(key).join("[redacted]");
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

/**
 * A fetch that stops at the deadline, `timeoutMs` from now, and, when the
 * service is busy, sends the request again after the time `Retry-After` names, or
 * half a second that doubles each time, as long as that leaves time before the deadline.
 */
export function patientFetch(
  send: typeof fetch,
  timeoutMs: number,
  deadline: AbortSignal,
): typeof fetch {
  const end = Date.now() + timeoutMs;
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

/** A reply that is not a success, as the service gave it. */
export interface ServiceReply {
  status: number;
  /** The parsed JSON, or the text when it is not JSON. */
  body: unknown;
}

/** What a failed reply means. What is left out is read from the status. */
export interface ServiceFault {
  code?: ErrorCode;
  /** Becomes `details.reason`. */
  reason?: string;
  /** The service's own words. The key is taken out of them. */
  message?: string;
  details?: ErrorDetails;
}

export interface HostedServiceOptions {
  /** Names the service in its errors. */
  id: string;
  /** Name of the environment variable that holds the key. */
  keyEnv: string;
  /** The headers that carry the key. Default `authorization: Bearer <key>`. */
  auth?: (key: string) => Record<string, string>;
  /** Reads the service's own account of a failure. */
  explain?: (reply: ServiceReply) => ServiceFault | undefined;
  /** fetch used for every request; defaults to the global fetch. */
  fetch?: typeof fetch;
}

export interface ServiceRequest {
  /** Default `"POST"` with a body, else `"GET"`. */
  method?: string;
  headers?: Record<string, string>;
  body?: string | FormData | Blob | Uint8Array<ArrayBuffer>;
  /** Time allowed for the reply in milliseconds, with any further tries. Default 600000 (10 minutes). */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Largest reply that is read. Default 64 MiB. */
  maxReplyBytes?: number;
}

export interface HostedService {
  readonly id: string;
  /** Whether the key's variable is set. */
  available(): boolean;
  /** Sends one request with the key and returns the JSON of the reply. Throws `ConvertError`. */
  request(url: string, request?: ServiceRequest): Promise<unknown>;
  /** Takes every key this service has sent out of a text, for an error or a warning that repeats the service's words. */
  redact(text: string): string;
}

/** The longest string there can be. */
const LONGEST = 0x1fffffe8;

/** Reads a reply up to `most` bytes; undefined, with the rest not read, when it is longer. */
async function readUpTo(reply: Response, most: number): Promise<string | undefined> {
  const parts: Uint8Array[] = [];
  let length = 0;
  for await (const part of reply.body ?? []) {
    length += part.byteLength;
    if (length > most) return undefined;
    parts.push(part);
  }
  return Buffer.concat(parts, length).toString("utf8");
}

/** What a status means when the service does not say more. */
function faultOf(status: number): { code: ErrorCode; reason: string } {
  if (status === 401 || status === 403) {
    return { code: "service_failed", reason: "credential_rejected" };
  }
  if (status === 402 || status === 429) return { code: "service_failed", reason: "over_quota" };
  if (status === 408 || status === 504) return { code: "service_failed", reason: "timeout" };
  if (status === 413) return { code: "input_refused", reason: "too_large" };
  if (status === 400 || status === 415 || status === 422) {
    return { code: "convert_failed", reason: "request_refused" };
  }
  return { code: "service_failed", reason: "unavailable" };
}

/** The key goes only over HTTPS, or to this machine. */
function safeUrl(id: string, address: string): string {
  const url = URL.parse(address);
  const here = /^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(url?.hostname ?? "");
  if (url?.protocol === "https:" || (url?.protocol === "http:" && here)) return url.href;
  throw new ConvertError("invalid_input", `${id}: the address must start with https://`, {
    service: id,
    option: "url",
  });
}

/**
 * A client for one HTTP service that answers in JSON, for a converter or a transcriber of your own. It reads the
 * key when a request is made and keeps it out of every error, follows no redirect, stops at the
 * deadline, asks a busy service again, and tells failures apart in `details.reason`.
 */
export function hostedService(options: HostedServiceOptions): HostedService {
  const { id, explain, auth = (key) => ({ authorization: `Bearer ${key}` }) } = options;
  const keyEnv = checkKeyEnv(id, options.keyEnv);
  const send = options.fetch ?? globalThis.fetch;
  const sent = new Set<string>();

  const failed = (reason: string, message: string, details: ErrorDetails = {}) =>
    new ConvertError("service_failed", `${id}: ${message}`, { service: id, reason, ...details });

  function refused(reply: Response, body: unknown, key: string): ConvertError {
    const { status } = reply;
    const said = explain?.({ status, body }) ?? {};
    const usual = faultOf(status);
    const code = said.code ?? usual.code;
    // A code of the service's own leaves the usual reason behind.
    const reason = said.reason ?? (code === usual.code ? usual.reason : undefined);
    const words = redact(said.message ?? "", key).slice(0, 500);
    const wait = reason === "over_quota" ? retryAfter(reply.headers.get("retry-after")) : undefined;
    const message =
      reason === "credential_rejected"
        ? `the service refused the key in ${keyEnvLabel(keyEnv)} (HTTP ${status}); ${words || "check that it is a valid key"}`
        : words || `HTTP ${status}`;
    return new ConvertError(code, `${id}: ${message}`, {
      service: id,
      ...(reason === undefined ? {} : { reason }),
      status,
      ...(reason === "credential_rejected" ? keyEnvDetail(keyEnv) : {}),
      ...(wait === undefined ? {} : { retryAfterS: Math.ceil(wait / 1000) }),
      ...said.details,
    });
  }

  return {
    id,
    redact: (text) => [...sent].reduce(redact, text),
    available: () => (process.env[keyEnv] ?? "") !== "",
    async request(address, request = {}) {
      const { headers, body, timeoutMs = 600_000, signal, maxReplyBytes = 64 * 2 ** 20 } = request;
      const url = safeUrl(id, address);
      const key = readKey(id, keyEnv);
      sent.add(key);
      signal?.throwIfAborted();
      const deadline = AbortSignal.timeout(timeoutMs);
      const either = signal ? AbortSignal.any([signal, deadline]) : deadline;
      let reply: Response;
      let text: string | undefined;
      try {
        reply = await patientFetch(
          send,
          timeoutMs,
          either,
        )(url, {
          method: request.method ?? (body === undefined ? "GET" : "POST"),
          redirect: "error",
          headers: { ...headers, ...auth(key) },
          ...(body === undefined ? {} : { body }),
        });
        text = await readUpTo(reply, Math.min(maxReplyBytes, LONGEST));
      } catch (e) {
        signal?.throwIfAborted();
        if (deadline.aborted) throw failed("timeout", `no reply in ${timeoutMs} ms`);
        // fetch says only "fetch failed", and why in its cause.
        const why = e instanceof Error && e.cause instanceof Error ? e.cause : e;
        const said = why instanceof Error ? why.message : String(why);
        throw failed("unavailable", redact(`the request failed: ${said}`, key));
      }
      if (text === undefined) {
        throw failed("reply_too_large", `the reply is over ${maxReplyBytes} bytes`);
      }
      let json: unknown;
      let isJson = true;
      try {
        json = JSON.parse(text);
      } catch {
        isJson = false;
      }
      if (!reply.ok) throw refused(reply, isJson ? json : text, key);
      if (!isJson) {
        throw failed("unavailable", "the reply is not JSON", { status: reply.status });
      }
      return json;
    },
  };
}
