import type { Root } from "mdast";
import { headingText } from "./plain.ts";

export function headingTitle(tree: Root): string | undefined {
  for (const block of tree.children) {
    if (block.type === "heading" && block.depth === 1) {
      const title = headingText(block);
      if (title) return title;
    }
  }
  return undefined;
}

export interface HeadingName {
  level: number;
  title: string;
}

/** Even an unnamed heading has a range, but only names belong in the path. */
export function headingPath<T extends HeadingName>(
  open: T[],
  heading: T,
  close?: (entry: T) => void,
): string[] {
  while (open.length && (open.at(-1) as T).level >= heading.level) {
    const previous = open.pop() as T;
    close?.(previous);
  }
  open.push(heading);
  return open.map((entry) => entry.title).filter(Boolean);
}
