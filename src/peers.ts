import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type {
  LiteParseConfig,
  LiteParseModule,
  LiteParseParser,
  LiteParseResult,
  PageComplexity,
} from "./liteparse-types.ts";

export interface Peer {
  name: string;
  version: string;
  converter: string;
  install: string;
}

const VERSION = "2.26.0";

const peer = (name: string, converter: string): Peer => ({
  name,
  version: VERSION,
  converter,
  install: `npm install --save-exact ${name}@${VERSION}`,
});

export const native: Peer = peer("@llamaindex/liteparse", "liteparse");
export const wasm: Peer = peer("@llamaindex/liteparse-wasm", "liteparse-wasm");
export const peers: readonly Peer[] = [native, wasm];

export interface PeerState {
  peer: Peer;
  installed: boolean;
  found?: string;
}

const require = createRequire(import.meta.url);

/** `found` is the installed version; `installed` only when it is exactly the pinned one. */
export function peerState(
  peer: Peer,
  resolve: (specifier: string) => string = require.resolve,
): PeerState {
  try {
    const manifest = JSON.parse(readFileSync(resolve(`${peer.name}/package.json`), "utf8"));
    const found = typeof manifest.version === "string" ? manifest.version : undefined;
    return found === undefined
      ? { peer, installed: false }
      : { peer, installed: found === peer.version, found };
  } catch {
    return { peer, installed: false };
  }
}

type RawParser = {
  parse(data: Buffer | Uint8Array): Promise<LiteParseResult>;
  isComplex(data: Buffer | Uint8Array): Promise<PageComplexity[]>;
};
type RawModule = { LiteParse: new (config: LiteParseConfig) => RawParser };

function wrap(raw: RawModule, convert: (data: Uint8Array) => Buffer | Uint8Array): LiteParseModule {
  class Wrapped implements LiteParseParser {
    readonly #inner: RawParser;
    constructor(config: LiteParseConfig) {
      this.#inner = new raw.LiteParse(config);
    }
    parse(data: Uint8Array): Promise<LiteParseResult> {
      return this.#inner.parse(convert(data));
    }
    isComplex(data: Uint8Array): Promise<PageComplexity[]> {
      return this.#inner.isComplex(convert(data));
    }
  }
  return { LiteParse: Wrapped };
}

let loadingNative: Promise<LiteParseModule | undefined> | undefined;
let loadingWasm: Promise<LiteParseModule | undefined> | undefined;

/** Loads the native peer once; undefined when it is missing, at another version, or fails to load. */
export function loadNativePeer(): Promise<LiteParseModule | undefined> {
  loadingNative ??= (async () => {
    try {
      if (!peerState(native).installed) return undefined;
      const raw: RawModule = await import(pathToFileURL(require.resolve(native.name)).href);
      return wrap(raw, (data) => Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    } catch {
      return undefined;
    }
  })();
  return loadingNative;
}

/** Loads the wasm peer and instantiates its module once; undefined when that fails. */
export function loadWasmPeer(): Promise<LiteParseModule | undefined> {
  loadingWasm ??= (async () => {
    try {
      if (!peerState(wasm).installed) return undefined;
      const manifest = pathToFileURL(require.resolve(`${wasm.name}/package.json`));
      const url = new URL("pkg/liteparse_wasm.js", manifest);
      const raw: RawModule & { initSync(init: { module: Uint8Array }): unknown } = await import(
        url.href
      );
      raw.initSync({ module: readFileSync(new URL("liteparse_wasm_bg.wasm", url)) });
      return wrap(raw, (data) => data);
    } catch {
      return undefined;
    }
  })();
  return loadingWasm;
}
