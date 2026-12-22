import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { unescapeXml } from "../xml.ts";
import { type Doc, load, plain } from "./anydoc.ts";

/** A cell as its number format shows it, with the web or mail address it links to. */
export interface FormattedCell {
  text: string;
  url?: string;
}

export interface FormattedSheet {
  name: string;
  hidden: boolean;
  /** Formulas the file holds no result for. */
  uncached: number;
  /** The used cells, with the 0-based position of the first; undefined on an empty sheet. */
  cells?: { rows: FormattedCell[][]; top: number; left: number };
}

export interface FormattedBook {
  sheets: FormattedSheet[];
}

const attribute = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\s(?:\\w+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  const value = m?.[1] ?? m?.[2];
  return value === undefined ? undefined : unescapeXml(value);
};

/** 0-based row and column of an A1 reference. */
function position(ref: string): { row: number; col: number } | undefined {
  const m = /^([A-Z]{1,3})(\d+)/.exec(ref);
  if (!m) return undefined;
  let col = 0;
  for (const ch of m[1] as string) col = col * 26 + ch.charCodeAt(0) - 64;
  return { row: Number(m[2]) - 1, col: col - 1 };
}

/** Relationship targets of a part by id: package paths inside `xl/`, or the address when external. */
function relationships(xml: string): Map<string, { target: string; external: boolean }> {
  const out = new Map<string, { target: string; external: boolean }>();
  for (const [tag] of xml.matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)) {
    const id = attribute(tag, "Id");
    const target = attribute(tag, "Target");
    if (id && target) {
      out.set(id, { target, external: attribute(tag, "TargetMode") === "External" });
    }
  }
  return out;
}

const cellTag = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;

interface Scan {
  top: number;
  left: number;
  bottom: number;
  right: number;
  uncached: number;
}

/** Where a sheet's content starts and ends, and the formulas with no saved result. */
function scan(xml: string): Scan {
  const s: Scan = { top: Infinity, left: Infinity, bottom: -1, right: -1, uncached: 0 };
  for (const [, attributes = "", body = ""] of xml.matchAll(cellTag)) {
    const formula = /<(?:\w+:)?f\b/.test(body);
    const value = /<(?:\w+:)?(?:v|t)\b[^>/]*>[^<]/.test(body);
    if (!value && !formula) continue;
    if (!value && !/\bt\s*=\s*["']str["']/.test(attributes)) s.uncached++;
    const at = position(attribute(` ${attributes}`, "r") ?? "");
    if (!at) continue;
    s.top = Math.min(s.top, at.row);
    s.left = Math.min(s.left, at.col);
    s.bottom = Math.max(s.bottom, at.row);
    s.right = Math.max(s.right, at.col);
  }
  return s;
}

/** Addresses of linked cells by `row,col`; only web and mail links are kept. */
function links(xml: string, rels: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const targets = relationships(rels ?? "");
  for (const [tag] of xml.matchAll(/<(?:\w+:)?hyperlink\b[^>]*>/g)) {
    const at = position(attribute(tag, "ref") ?? "");
    const rel = targets.get(attribute(tag, "id") ?? "");
    if (at && rel?.external && /^(?:https?|mailto):/i.test(rel.target)) {
      out.set(`${at.row},${at.col}`, rel.target);
    }
  }
  return out;
}

/**
 * Reads a workbook with every cell as its number format shows it: `$1,200.50`, `09:15:00`,
 * `02134`, `#DIV/0!`, dates as `2026-03-14`. Undefined when anydoc cannot read the workbook
 * whole or its sheets do not match the package, so the caller can read the stored values.
 */
export async function readFormatted(bytes: Uint8Array): Promise<FormattedBook | undefined> {
  let doc: Doc;
  let listed: { name: string; hidden: boolean; path: string }[];
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (f) => /\.(?:xml|rels)$/i.test(f.name) });
    const read = (name: string): string => {
      const part = files[name];
      return part ? strFromU8(part) : "";
    };
    const workbook = read("xl/workbook.xml");
    const targets = relationships(read("xl/_rels/workbook.xml.rels"));
    listed = [...workbook.matchAll(/<(?:\w+:)?sheet\s[^>]*>/g)].map(([tag]) => {
      const target = targets.get(attribute(tag, "id") ?? "")?.target ?? "";
      return {
        name: attribute(tag, "name") ?? "",
        hidden: /hidden$/i.test(attribute(tag, "state") ?? ""),
        path: target.startsWith("/") ? target.slice(1) : `xl/${target}`,
      };
    });
    if (listed.length === 0 || listed.some((s) => !s.name || !files[s.path])) return undefined;
    // anydoc leaves out hidden sheets, rows and columns, so they are shown to it.
    let changed = false;
    const show = (path: string, hidden: RegExp): void => {
      const xml = read(path);
      const shown = xml.replace(hidden, "$1");
      if (shown === xml) return;
      files[path] = strToU8(shown);
      changed = true;
    };
    show(
      "xl/workbook.xml",
      /(<(?:\w+:)?sheet\b[^>]*?)\sstate\s*=\s*(?:"(?:very)?hidden"|'(?:very)?hidden')/gi,
    );
    for (const { path } of listed) {
      show(path, /(<(?:\w+:)?(?:row|col)\b[^>]*?)\shidden\s*=\s*(?:"(?:1|true)"|'(?:1|true)')/g);
    }
    const shown = changed ? zipSync(files, { level: 0 }) : bytes;
    doc = (await load()).toDocument(shown, "xlsx");
  } catch {
    return undefined;
  }

  const tables = doc.blocks.filter((b) => b.kind === "table");
  const sheets: FormattedSheet[] = [];
  let used = 0;
  for (const { name, hidden, path } of listed) {
    const xml = strFromU8(files[path] as Uint8Array);
    // anydoc reads a truncated sheet as far as it goes and says nothing.
    if (!/(?:<\/(?:\w+:)?\w+|\/)>\s*$/.test(xml.slice(-200))) return undefined;
    const at = scan(xml);
    if (at.bottom < 0) {
      sheets.push({ name, hidden, uncached: 0 });
      continue;
    }
    const grid = tables[used++]?.table?.grid;
    // The table starts at the first used cell, so a table too small means the two disagree.
    const width = grid?.reduce((n, r) => Math.max(n, r.length), 0) ?? 0;
    if (!grid || grid.length < at.bottom - at.top + 1 || width < at.right - at.left + 1) {
      return undefined;
    }
    const slash = path.lastIndexOf("/");
    const rels = files[`${path.slice(0, slash)}/_rels${path.slice(slash)}.rels`];
    const urls = links(xml, rels && strFromU8(rels));
    const rows = grid.map((row, r) =>
      row.map((slot, c): FormattedCell => {
        const text = slot.cell?.blocks.map((b) => plain(b.content)).join(" ") ?? "";
        const url = urls.get(`${at.top + r},${at.left + c}`);
        return url ? { text, url } : { text };
      }),
    );
    sheets.push({
      name,
      hidden,
      uncached: at.uncached,
      cells: { rows, top: at.top, left: at.left },
    });
  }
  return used === tables.length ? { sheets } : undefined;
}
