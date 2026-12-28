import type { ListItem, Root } from "mdast";
import { AnchorBook } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { DocumentMetadata } from "../document.ts";
import { decodeText } from "../text.ts";
import { anchorSections } from "./html.ts";
import { withLinks } from "./text.ts";

const mediaType = "text/calendar";

interface Property {
  name: string;
  params: Map<string, string>;
  value: string;
}

/** One content line, `NAME;PARAM="a:b":value`; a colon or semicolon in quotes belongs to the parameter. */
function property(line: string): Property | undefined {
  const parts: string[] = [];
  let quoted = false;
  let from = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === ";" || c === ":")) {
      parts.push(line.slice(from, i));
      from = i + 1;
      if (c === ":") {
        const [name = "", ...params] = parts;
        return {
          name: name.toUpperCase(),
          params: new Map(
            params.map((p) => {
              const at = p.indexOf("=");
              return [p.slice(0, at).toUpperCase(), p.slice(at + 1).replace(/^"|"$/g, "")];
            }),
          ),
          value: line.slice(i + 1),
        };
      }
    }
  }
  return undefined;
}

const unescaped = (value: string): string =>
  value.replace(/\\([\\;,nN])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c)).trim();

/** `20260314T093000` as `2026-03-14 09:30`, with its time zone. */
function when({ value, params }: Property): string {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(value.trim());
  if (!m) return value.trim();
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  if (m[4] === undefined) return day;
  const zone = m[7] ? "UTC" : params.get("TZID");
  return `${day} ${m[4]}:${m[5]}${m[6] === "00" ? "" : `:${m[6]}`}${zone ? ` ${zone}` : ""}`;
}

function person({ value, params }: Property): string {
  const address = value.trim().replace(/^mailto:/i, "");
  const name = params.get("CN");
  return name && name !== address ? `${name} <${address}>` : address;
}

const shown = new Set(["VEVENT", "VTODO", "VJOURNAL"]);

/** iCalendar files and invitations: a section for each event, task or journal entry. */
export const calendarConverter: Converter = {
  id: "calendar",
  revision: "1",
  accepts: [mediaType],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  async available() {
    return true;
  },
  async estimate({ bytes }: ConverterInput): Promise<Estimate> {
    const size = bytes.byteLength;
    return { mediaType, bytes: size, pages: Math.ceil(size / 3000) || 1, pagesExact: false };
  },
  async convert({ bytes, hints }: ConverterInput): Promise<ConverterResult> {
    // A line that starts with a space or tab carries on the one before.
    const lines = decodeText(bytes, hints.encoding)
      .replace(/\r\n?/g, "\n")
      .replace(/\n[ \t]/g, "")
      .split("\n");
    const calendar: Property[] = [];
    const entries: Property[][] = [];
    const open: { name: string; properties: Property[] }[] = [];
    for (const line of lines) {
      const p = property(line);
      if (!p) continue;
      const component = p.value.trim().toUpperCase();
      if (p.name === "BEGIN") {
        const properties = component === "VCALENDAR" ? calendar : [];
        // Not the alarms and time zones inside or beside the entries.
        if (shown.has(component)) entries.push(properties);
        open.push({ name: component, properties });
      } else if (p.name === "END") open.pop();
      else open.at(-1)?.properties.push(p);
    }

    const tree: Root = { type: "root", children: [] };
    const titles: string[] = [];
    for (const entry of entries) {
      const all = (name: string) => entry.filter((p) => p.name === name);
      const value = (name: string) => unescaped(all(name)[0]?.value ?? "");
      const title = value("SUMMARY").replace(/\s+/g, " ") || "Untitled";
      titles.push(title);
      tree.children.push({ type: "heading", depth: 2, children: [{ type: "text", value: title }] });
      const [start, end, due] = ["DTSTART", "DTEND", "DUE"].map((n) => all(n)[0]);
      // The end of an all-day event is the day after it.
      const until = end && !end.value.includes("T") ? `before ${when(end)}` : end && when(end);
      const fields: [string, string | undefined][] = [
        ["When", start && [when(start), until].filter(Boolean).join(" to ")],
        ["Duration", value("DURATION")],
        ["Due", due && when(due)],
        ["Repeats", value("RRULE")],
        ["Where", value("LOCATION").replace(/(?<!\s)\s*\n\s*/g, ", ")],
        ["Status", value("STATUS")],
        ["Organizer", all("ORGANIZER").map(person).join(", ")],
        ["Attendees", all("ATTENDEE").map(person).join(", ")],
        ["URL", value("URL")],
      ];
      const items = fields.flatMap(([label, text]): ListItem[] =>
        text
          ? [
              {
                type: "listItem",
                spread: false,
                children: [{ type: "paragraph", children: withLinks(`${label}: ${text}`) }],
              },
            ]
          : [],
      );
      if (items.length > 0) {
        tree.children.push({ type: "list", ordered: false, spread: false, children: items });
      }
      for (const block of value("DESCRIPTION").split(/\n\s*\n/)) {
        if (block.trim() === "") continue;
        const text = block.replace(/^[ \t]+|(?<![ \t])[ \t]+$/gm, "").trim();
        tree.children.push({ type: "paragraph", children: withLinks(text) });
      }
    }
    const book = new AnchorBook();
    anchorSections(tree, book);
    const of = (name: string) => unescaped(calendar.find((p) => p.name === name)?.value ?? "");
    const title = of("X-WR-CALNAME") || of("NAME") || (titles.length === 1 ? titles[0] : undefined);
    const properties: NonNullable<DocumentMetadata["properties"]> = { entryCount: entries.length };
    if (of("METHOD")) properties.method = of("METHOD");
    return {
      tree,
      metadata: { ...(title ? { title } : {}), properties },
      anchors: book.list(),
      warnings: [],
      assets: [],
    };
  },
};
