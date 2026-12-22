import type { PhrasingContent } from "mdast";

/** Markup LiteParse writes into block text, or a `$…$` run that holds a TeX command. */
const token =
  /\\([!-/:-@[-`{-~])|(\*{1,3})|<(\/?)(u|sup|sub)>|\$((?=[^$\n]*\\[A-Za-z{}])[^$\n]+)\$/g;

interface Open {
  mark: string;
  children: PhrasingContent[];
}

function push(into: PhrasingContent[], value: string): void {
  if (value === "") return;
  const last = into.at(-1);
  if (last?.type === "text") last.value += value;
  else into.push({ type: "text", value });
}

/** The source of a mark that was never closed. */
const literal = (mark: string): string => (mark.startsWith("*") ? mark : `<${mark}>`);

function wrap(mark: string, children: PhrasingContent[]): PhrasingContent[] {
  if (children.length === 0) return [];
  switch (mark) {
    case "*":
      return [{ type: "emphasis", children }];
    case "**":
      return [{ type: "strong", children }];
    case "***":
      return [{ type: "strong", children: [{ type: "emphasis", children }] }];
    case "u":
      return children;
    default:
      return [
        { type: "html", value: `<${mark}>` },
        ...children,
        { type: "html", value: `</${mark}>` },
      ];
  }
}

/**
 * Reads the inline markup in LiteParse's block text: `*`, `**`, `***`, `<sup>`, `<sub>`, `<u>`,
 * TeX between dollars and backslash escapes. It is not CommonMark: LiteParse leaves other
 * characters, such as `_`, `&` and a backtick, as the page has them. A mark with no partner
 * is text. Table cells carry no escapes or emphasis, so `cell` reads only the tags.
 */
export function parseInline(text: string, options: { cell?: boolean } = {}): PhrasingContent[] {
  const stack: Open[] = [{ mark: "", children: [] }];
  const top = (): PhrasingContent[] => (stack.at(-1) as Open).children;
  const add = (nodes: PhrasingContent[]): void => {
    for (const node of nodes) {
      if (node.type === "text") push(top(), node.value);
      else top().push(node);
    }
  };
  let at = 0;
  for (const m of text.matchAll(token)) {
    const [source, escaped, stars, slash, tag, tex] = m;
    if (options.cell && tag === undefined) continue;
    push(top(), text.slice(at, m.index));
    at = m.index + source.length;
    if (escaped !== undefined) {
      push(top(), escaped);
    } else if (tex !== undefined) {
      top().push({ type: "inlineMath", value: tex });
    } else {
      const mark = (stars ?? tag) as string;
      const open = stack.findLastIndex((o) => o.mark === mark);
      if (open > 0 && (stars !== undefined || slash === "/")) {
        // Close the marks left open inside this one as text.
        while (stack.length - 1 > open) {
          const inner = stack.pop() as Open;
          push(top(), literal(inner.mark));
          add(inner.children);
        }
        const done = stack.pop() as Open;
        add(wrap(mark, done.children));
      } else if (slash === "/") {
        push(top(), source);
      } else {
        stack.push({ mark, children: [] });
      }
    }
  }
  push(top(), text.slice(at));
  while (stack.length > 1) {
    const open = stack.pop() as Open;
    push(top(), literal(open.mark));
    add(open.children);
  }
  return (stack[0] as Open).children;
}
