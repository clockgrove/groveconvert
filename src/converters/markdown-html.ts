import type { Html, Link, Nodes, Parent, PhrasingContent, Root, RootContent } from "mdast";
import type { Warning } from "../document.ts";
import { htmlFragment } from "./html.ts";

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
const removedWithText = new Set(["script", "style", "iframe", "object", "embed", "template"]);
const blockParents = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);

/**
 * Replaces raw HTML in a Markdown tree with the Markdown it shows. Comments, scripts, hidden
 * elements and embedded content go, as they do from an HTML page. A few inline tags, such as
 * `<sup>`, stay without their attributes.
 */
export function readRawHtml(tree: Root): Warning[] {
  const warnings = new Map<string, Warning>();
  const read = (html: string): RootContent[] => {
    const { children, warnings: found } = htmlFragment(html);
    for (const w of found) warnings.set(`${w.code} ${w.message}`, w);
    return children;
  };

  const inline = (nodes: PhrasingContent[]): PhrasingContent[] => {
    const out: PhrasingContent[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i] as PhrasingContent;
      if (node.type !== "html") {
        out.push(node);
        continue;
      }
      const m = /^<(\/?)([a-z][a-z0-9-]*)/i.exec(node.value);
      if (!m) continue;
      const name = (m[2] as string).toLowerCase();
      if (kept.has(name)) {
        out.push({ type: "html", value: `<${m[1]}${name}>` });
        continue;
      }
      if (m[1] === "/") continue;
      const end = nodes.findIndex(
        (n, at) => at > i && n.type === "html" && closes((n as Html).value, name),
      );
      if (removedWithText.has(name)) {
        read(`${node.value}</${name}>`);
        i = end < 0 ? nodes.length : end;
        continue;
      }
      // One element on its own tells whether it is hidden, a link or an image.
      const [block] = read(`${node.value}x</${name}>`);
      const shown = block && "children" in block ? (block.children as PhrasingContent[]) : [];
      if (name === "img") {
        out.push(...shown.filter((n) => n.type === "image"));
      } else if (shown.length === 0 && end >= 0) {
        i = end;
      } else if (shown[0]?.type === "link" && end >= 0) {
        const link: Link = {
          ...shown[0],
          children: inline(nodes.slice(i + 1, end)) as Link["children"],
        };
        out.push(link);
        i = end;
      }
    }
    return out;
  };

  const visit = (node: Nodes): void => {
    if (!("children" in node)) return;
    const parent = node as Parent;
    if (!parent.children.some((c) => c.type === "html")) {
      // Nothing to replace here.
    } else if (blockParents.has(node.type)) {
      parent.children = parent.children.flatMap((c) => (c.type === "html" ? read(c.value) : [c]));
    } else {
      parent.children = inline(parent.children as PhrasingContent[]);
    }
    for (const child of parent.children) visit(child as Nodes);
  };
  visit(tree);
  return [...warnings.values()];
}

const closes = (html: string, name: string): boolean =>
  html.toLowerCase().replace(/\s/g, "") === `</${name}>`;
