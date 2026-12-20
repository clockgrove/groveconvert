import type { Node } from "mdast";
import type { Anchor } from "./document.ts";

declare module "mdast" {
  interface Data {
    /** Ids of the anchors this block maps to. */
    anchors?: string[];
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An anchor without its id. */
export type AnchorLocation = DistributiveOmit<Anchor, "id">;

const same = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => {
  const keys = Object.keys(a).filter((k) => a[k] !== undefined);
  const other = Object.keys(b).filter((k) => b[k] !== undefined);
  return keys.length === other.length && keys.every((k) => deepEqual(a[k], b[k]));
};

function deepEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => deepEqual(v, b[i]))
    );
  }
  if (typeof a === "object" && typeof b === "object" && a && b) {
    return same(a as Record<string, unknown>, b as Record<string, unknown>);
  }
  return a === b;
}

/** Hands out anchors with ids `a1`, `a2`, … in order of first use. */
export class AnchorBook {
  readonly #anchors: Anchor[] = [];

  /** Returns the id of `location`, adding it unless an identical one exists. */
  add(location: AnchorLocation): string {
    const found = this.#anchors.find((a) => {
      const { id: _, ...rest } = a;
      return same(rest, location);
    });
    if (found) return found.id;
    const id = `a${this.#anchors.length + 1}`;
    this.#anchors.push({ id, ...location } as Anchor);
    return id;
  }

  list(): Anchor[] {
    return [...this.#anchors];
  }
}

/** Appends anchor ids to the block's `data.anchors` (no duplicates) and returns the block. */
export function anchorBlock<T extends Node>(node: T, ...ids: string[]): T {
  const data = (node.data ??= {});
  const anchors = (data.anchors ??= []);
  for (const id of ids) if (!anchors.includes(id)) anchors.push(id);
  return node;
}
