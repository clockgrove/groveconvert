import { defaultRegistry } from "./converters/index.ts";
import { peerState, peers } from "./peers.ts";

export interface MissingPeer {
  name: string;
  version: string;
  /** The command that installs the pinned version. */
  install: string;
  /** The converter this peer enables. */
  converter: string;
  /** The version present when it is not the pinned one. */
  found?: string;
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
    const state = peerState(peer);
    if (state.installed) continue;
    missing.push({
      name: peer.name,
      version: peer.version,
      install: peer.install,
      converter: peer.converter,
      ...(state.found !== undefined ? { found: state.found } : {}),
    });
  }
  return { converters, missing };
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
