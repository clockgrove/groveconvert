import { defaultRegistry } from "./converters/index.ts";
import { loadError, type Peer, peerState, peers } from "./peers.ts";

export interface MissingPeer {
  name: string;
  version: string;
  /** The command that installs the pinned version. */
  install: string;
  /** The converter this peer enables. */
  converter: string;
  /** The version present when it is not the pinned one. */
  found?: string;
  /** Why the pinned version, though installed, failed to load (no prebuilt binary for this platform, say). */
  error?: string;
}

export interface Availability {
  /** Ids of the default converters that can run here, in registry order. */
  converters: string[];
  missing: MissingPeer[];
}

export interface MediaTypeRoute {
  mediaType: string;
  /** What `convert()` picks without a named converter; absent when no local converter can run. */
  converter?: string;
  /** Every converter that accepts the type, in registry order. */
  candidates: string[];
}

/** Which default converters can run here and which optional peers are missing. */
export async function available(): Promise<Availability> {
  const converters: string[] = [];
  for (const c of defaultRegistry().list()) if (await c.available()) converters.push(c.id);
  const missing: MissingPeer[] = [];
  for (const peer of peers) {
    const entry = missingPeer(peer);
    if (entry !== undefined) missing.push(entry);
  }
  return { converters, missing };
}

/** The `missing` entry of a peer that is not installed at its pin or failed to load; undefined when it is usable. */
export function missingPeer(
  peer: Peer,
  resolve?: (specifier: string) => string,
): MissingPeer | undefined {
  const state = peerState(peer, resolve);
  const error = state.installed ? loadError(peer) : undefined;
  if (state.installed && error === undefined) return undefined;
  return {
    name: peer.name,
    version: peer.version,
    install: peer.install,
    converter: peer.converter,
    ...(state.found !== undefined && !state.installed ? { found: state.found } : {}),
    ...(error !== undefined ? { error } : {}),
  };
}

/** Which converter handles each media type any default converter accepts. */
export async function describe(): Promise<MediaTypeRoute[]> {
  const registry = defaultRegistry();
  const all = registry.list();
  const types = [...new Set(all.flatMap((c) => c.accepts))].sort();
  const routes: MediaTypeRoute[] = [];
  for (const mediaType of types) {
    const candidates = all.filter((c) => c.accepts.includes(mediaType)).map((c) => c.id);
    try {
      routes.push({ mediaType, converter: (await registry.select(mediaType)).id, candidates });
    } catch {
      routes.push({ mediaType, candidates });
    }
  }
  return routes;
}
