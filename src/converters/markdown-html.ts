import type { Link, Nodes, Parent, PhrasingContent, Root, RootContent } from "mdast";
import type { Warning } from "../document.ts";
import { htmlFragment, removals } from "./html.ts";
import { ShownReader } from "./shown.ts";

/** Inline tags that Markdown has no form for and that only style their text. */
const kept = new Set([
  "br",
  "sub",
  "sup",
  "kbd",
  "mark",
  "ins",
  "del",
  "u",
  "small",
  "abbr",
  "wbr",
]);
const blockParents = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);

/**
 * Replaces raw HTML in a Markdown tree with the Markdown it shows. Comments, scripts, hidden
 * elements and embedded content go, as they do from an HTML page. A few inline tags, such as
 * `<sup>`, stay without their attributes.
 */
export function readRawHtml(tree: Root): Warning[] {
  const warnings = new Map<string, Warning>();
  const warn = (found: Warning[]) => {
    for (const w of found) warnings.set(`${w.code} ${w.message}`, w);
  };
  const read = (html: string): RootContent[] => {
    const { children, warnings: found } = htmlFragment(html);
    warn(found);
    return children;
  };
  /** The part of a piece of HTML that is shown, after the pieces before it. */
  const shownIn = (reader: ShownReader, html: string) => {
    const pieces = reader.read(html);
    warn(removals(reader.found, new Set()));
    return pieces;
  };

  const blocks = (nodes: RootContent[]): RootContent[] => {
    const reader = new ShownReader();
    return nodes.flatMap((node) => {
      if (node.type === "html")
        return read(
          shownIn(reader, node.value)
            .map((piece) => piece.value)
            .join(""),
        );
      reader.block();
      return reader.gone ? [] : [node];
    });
  };

  const inline = (nodes: PhrasingContent[]): PhrasingContent[] => {
    const out: PhrasingContent[] = [];
    const reader = new ShownReader();
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i] as PhrasingContent;
      if (node.type !== "html") {
        if (!reader.gone) out.push(node);
        continue;
      }
      // An inline HTML node is one token. Inside xmp even tag-shaped tokens are text.
      const [piece] = shownIn(reader, node.value);
      if (!piece) continue;
      if (!piece.tag) {
        out.push({ type: "text", value: piece.value });
        continue;
      }
      const m = /^<(\/?)([a-z][a-z0-9-]*)/i.exec(piece.value);
      if (!m) continue;
      const name = (m[2] as string).toLowerCase();
      if (kept.has(name)) {
        out.push({ type: "html", value: `<${m[1]}${name}>` });
        continue;
      }
      if (m[1] === "/") continue;
      // One element on its own tells whether it is a link, an image or nothing Markdown shows.
      const [block] = read(`${node.value}x</${name}>`);
      // A code block carries visible text in its value, without child nodes.
      if (block?.type === "code") continue;
      const shown = block && "children" in block ? (block.children as PhrasingContent[]) : [];
      if (name === "img") {
        out.push(...shown.filter((n) => n.type === "image"));
        continue;
      }
      if (shown.length > 0 && shown[0]?.type !== "link") continue;
      const end = closing(nodes, i, name);
      if (end < 0) continue;
      if (shown[0]?.type === "link") {
        const link: Link = {
          ...shown[0],
          children: inline(nodes.slice(i + 1, end)) as Link["children"],
        };
        out.push(link);
      }
      i = end;
    }
    return out;
  };

  const visit = (node: Nodes): void => {
    if (!("children" in node)) return;
    const parent = node as Parent;
    if (!parent.children.some((c) => c.type === "html")) {
      // Nothing to replace here.
    } else if (blockParents.has(node.type)) {
      parent.children = blocks(parent.children as RootContent[]);
    } else {
      parent.children = inline(parent.children as PhrasingContent[]);
    }
    for (const child of parent.children) visit(child as Nodes);
  };
  visit(tree);
  return [...warnings.values()];
}

/** Index of the tag that closes the element opened at `from`, or -1. */
function closing(nodes: PhrasingContent[], from: number, name: string): number {
  const tag = new RegExp(`^<(/?)${name}(?=[\\s/>])`, "i");
  let depth = 0;
  for (let i = from; i < nodes.length; i++) {
    const node = nodes[i] as PhrasingContent;
    const m = node.type === "html" ? tag.exec(node.value) : null;
    if (m) depth += m[1] === "/" ? -1 : 1;
    if (m && depth === 0) return i;
  }
  return -1;
}
