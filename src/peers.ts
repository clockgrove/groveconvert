import { runNative } from "./native.ts";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import satisfies from "semver/functions/satisfies.js";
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
  install: `npm install ${name}@${VERSION}`,
});

export const native: Peer = peer("@llamaindex/liteparse", "liteparse");
export const peers: readonly Peer[] = [native];

const aiInstall = "npm install ai@7.1.15 @ai-sdk/openai-compatible@3.0.109";
/** Hosted SDK peers; kept out of `peers`, which lists the ones default converters use. */
export const azureDocumentPeer: Peer = {
  name: "@azure-rest/ai-document-intelligence",
  version: "^1.1.0",
  converter: "azure-document-intelligence",
  install: "npm install @azure-rest/ai-document-intelligence@1.1.0",
};
export const textractPeer: Peer = {
  name: "@aws-sdk/client-textract",
  version: "^3.1194.0",
  converter: "textract",
  install: "npm install @aws-sdk/client-textract@3.1194.0",
};
export const googlePeer: Peer = {
  name: "@google-cloud/documentai",
  version: "^10.4.1",
  converter: "google-document-ai",
  install: "npm install @google-cloud/documentai@10.4.1",
};
export const contextPeer: Peer = {
  name: "context.dev",
  version: "^3.44.1",
  converter: "context-dev",
  install: "npm install context.dev@3.44.1",
};
export const mistralPeer: Peer = {
  name: "@mistralai/mistralai",
  version: "^4.2.0",
  converter: "mistral-ocr",
  install: "npm install @mistralai/mistralai@4.2.0",
};
export const reductoPeer: Peer = {
  name: "reductoai",
  version: "^0.22.0",
  converter: "reducto",
  install: "npm install reductoai@0.22.0",
};
export const aiPeer: Peer = {
  name: "ai",
  version: "^7.1.15",
  converter: "vision",
  install: aiInstall,
};
export const openaiCompatiblePeer: Peer = {
  name: "@ai-sdk/openai-compatible",
  version: "^3.0.109",
  converter: "vision",
  install: aiInstall,
};

/** Decodes HEIC and HEIF for LiteParse; LGPL, so it is an optional peer, not a dependency. */
export const heifPeer: Peer = {
  name: "libheif-js",
  version: "^1.23.7",
  converter: "liteparse",
  install: "npm install libheif-js@1.23.7",
};

/** Peers of the local speech models. */
export const transformersPeer: Peer = {
  name: "@huggingface/transformers",
  version: "^4.3.2",
  converter: "transcription",
  install: "npm install @huggingface/transformers@4.3.2",
};
export const sherpaPeer: Peer = {
  name: "sherpa-onnx-node",
  version: "^2.0.4",
  converter: "transcription",
  install: "npm install sherpa-onnx-node@2.0.4",
};

export interface PeerState {
  peer: Peer;
  installed: boolean;
  found?: string;
}

const require = createRequire(import.meta.url);

/** `found` is the installed version; `installed` when it meets the version requirement. */
export function peerState(
  peer: Peer,
  resolve: (specifier: string) => string = require.resolve,
): PeerState {
  try {
    // These do not export their manifest, which sits beside their entry point or one folder up.
    const path =
      peer.name === contextPeer.name
        ? join(dirname(resolve(peer.name)), "package.json")
        : peer.name === transformersPeer.name
          ? join(dirname(resolve(peer.name)), "..", "package.json")
          : resolve(`${peer.name}/package.json`);
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    const found = typeof manifest.version === "string" ? manifest.version : undefined;
    return found === undefined
      ? { peer, installed: false }
      : {
          peer,
          installed: peer.version.startsWith("^")
            ? satisfies(found, peer.version)
            : found === peer.version,
          found,
        };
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
      return runNative(() => this.#inner.parse(convert(data)));
    }
    isComplex(data: Uint8Array): Promise<PageComplexity[]> {
      return runNative(() => this.#inner.isComplex(convert(data)));
    }
  }
  return { LiteParse: Wrapped };
}

const loading = new Map<Peer, Promise<unknown>>();
const loadErrors = new Map<Peer, string>();

/** Loads an installed peer once; a load failure is kept for `loadError()` and `peerProblem()`. */
export function loadPeer<T>(
  peer: Peer,
  load: () => Promise<T>,
  resolve: (specifier: string) => string = require.resolve,
): Promise<T | undefined> {
  let pending = loading.get(peer);
  if (pending === undefined) {
    pending = (async () => {
      if (!peerState(peer, resolve).installed) return undefined;
      try {
        return await load();
      } catch (cause) {
        loadErrors.set(peer, cause instanceof Error ? cause.message : String(cause));
        return undefined;
      }
    })();
    loading.set(peer, pending);
  }
  return pending as Promise<T | undefined>;
}

/** Why an installed peer at a compatible version failed to load; undefined when it loaded or was not tried. */
export function loadError(peer: Peer): string | undefined {
  return loadErrors.get(peer);
}

/** Why a peer cannot be used: not installed, the wrong version, or the error that stopped it loading. */
export function peerProblem(
  peer: Peer,
  resolve: (specifier: string) => string = require.resolve,
): string | undefined {
  const state = peerState(peer, resolve);
  if (!state.installed) {
    const found = state.found === undefined ? "is not installed" : `${state.found} is installed`;
    return `${peer.name}@${peer.version} is needed and ${found}; install it with: ${peer.install}`;
  }
  const error = loadError(peer);
  return error === undefined ? undefined : `${peer.name} could not be loaded: ${error}`;
}

/** Loads LiteParse once, a dependency pinned to its exact version; undefined when it is missing, at another version, or fails to load. */
export function loadNativePeer(): Promise<LiteParseModule | undefined> {
  return loadPeer(native, async () => {
    const raw: RawModule = await import(pathToFileURL(require.resolve(native.name)).href);
    return wrap(raw, (data) => Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  });
}
