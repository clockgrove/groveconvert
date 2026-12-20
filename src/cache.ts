import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CanonicalDocument } from "./document.ts";

export interface CachedConversion {
  document: CanonicalDocument;
  /** Asset bytes by sha256, when the conversion asked for assets. */
  assets?: Map<string, Uint8Array>;
}

export interface ConversionCache {
  get(key: string): Promise<CachedConversion | undefined>;
  set(key: string, value: CachedConversion): Promise<void>;
}

export interface CacheKeyParts {
  /** sha256 hex of the input bytes. */
  source: string;
  converter: string;
  revision: string;
  /** sha256 hex of the options. */
  options: string;
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export function cacheKey(parts: CacheKeyParts): string {
  return sha256(JSON.stringify([parts.source, parts.converter, parts.revision, parts.options]));
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, stable((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

export function optionsHash(value: unknown): string {
  return sha256(JSON.stringify(stable(value)) ?? "null");
}

/** Keeps the most recent `maxEntries` results; reads and writes copy, so callers cannot change an entry. */
export function memoryCache(maxEntries = 64): ConversionCache {
  const entries = new Map<string, CachedConversion>();
  return {
    async get(key) {
      const hit = entries.get(key);
      return hit === undefined ? undefined : structuredClone(hit);
    },
    async set(key, value) {
      entries.delete(key);
      entries.set(key, structuredClone(value));
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value as string;
        entries.delete(oldest);
      }
    },
  };
}

interface Stored {
  document: CanonicalDocument;
  assets?: Record<string, string>;
}

/** One `<key>.json` per result; an unreadable file is a miss. */
export function directoryCache(dir: string): ConversionCache {
  mkdirSync(dir, { recursive: true });
  return {
    async get(key) {
      try {
        const stored = JSON.parse(await readFile(join(dir, `${key}.json`), "utf8")) as Stored;
        if (typeof stored.document?.markdown !== "string") return undefined;
        if (stored.assets === undefined) return { document: stored.document };
        const assets = new Map<string, Uint8Array>();
        for (const [hash, b64] of Object.entries(stored.assets)) {
          assets.set(hash, new Uint8Array(Buffer.from(b64, "base64")));
        }
        return { document: stored.document, assets };
      } catch {
        return undefined;
      }
    },
    async set(key, value) {
      const stored: Stored = { document: value.document };
      if (value.assets !== undefined) {
        stored.assets = Object.fromEntries(
          [...value.assets].map(([hash, bytes]) => [hash, Buffer.from(bytes).toString("base64")]),
        );
      }
      const file = join(dir, `${key}.json`);
      const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      await writeFile(temp, JSON.stringify(stored));
      await rename(temp, file);
    },
  };
}
