import type { Node } from "mdast";
import type { Anchor } from "./document.ts";

declare module "mdast" {
  interface Data {
    /** Ids of the anchors this block maps to. */
    anchors?: string[];
    /** A model wrote this block about the source, as a summary or a description: it is not in the source. */
    generated?: boolean;
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An anchor without its id. */
export type AnchorLocation = DistributiveOmit<Anchor, "id">;

/** The same text for equal locations, whatever the order of their keys. */
const keyOf = (location: AnchorLocation): string =>
  JSON.stringify(
    Object.entries(location)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );

/** Hands out anchors with ids `a1`, `a2`, … in order of first use. */
export class AnchorBook {
  readonly #anchors: Anchor[] = [];
  readonly #ids = new Map<string, string>();

  /** Returns the id of `location`, adding it unless an identical one exists. */
  add(location: AnchorLocation): string {
    const key = keyOf(location);
    const known = this.#ids.get(key);
    if (known !== undefined) return known;
    const id = `a${this.#anchors.length + 1}`;
    this.#ids.set(key, id);
    this.#anchors.push({ id, ...location } as Anchor);
    return id;
  }

  list(): Anchor[] {
    return [...this.#anchors];
  }
}

/** Marks a block that a model wrote about the source, and returns it. */
export function generatedBlock<T extends Node>(node: T): T {
  (node.data ??= {}).generated = true;
  return node;
}

/** Appends anchor ids to the block's `data.anchors` (no duplicates) and returns the block. */
export function anchorBlock<T extends Node>(node: T, ...ids: string[]): T {
  const data = (node.data ??= {});
  const anchors = (data.anchors ??= []);
  for (const id of ids) if (!anchors.includes(id)) anchors.push(id);
  return node;
}
