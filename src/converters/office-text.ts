import type { PhrasingContent } from "mdast";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/**
 * What anydoc loses or mixes into the text, put right in the file before it reads it: superscript and
 * subscript text gets marks that `scripts` turns into `<sup>` and `<sub>`, so that 10⁶ does not read as
 * 106, and comments and deleted text are taken out.
 */

/** Private-use characters that stand for `<sup>`, `<sub>` and their end while anydoc reads the file. */
const marks = { sup: "\uE5B1", sub: "\uE5B2", end: "\uE5B3" } as const;
const anyMark = /[\uE5B1-\uE5B3]/;

type Script = "sup" | "sub";
const marked = (script: Script, text: string) => `${marks[script]}${text}${marks.end}`;

export const withoutMarks = (text: string): string =>
  anyMark.test(text) ? text.replace(/[\uE5B1-\uE5B3]/g, "") : text;

/** The marked parts of `text` as `<sup>` and `<sub>`; `write` turns the text of each part into nodes. */
export function scripts(
  text: string,
  write: (text: string) => PhrasingContent[],
): PhrasingContent[] {
  if (!anyMark.test(text)) return write(text);
  return text.split(/([\uE5B1\uE5B2][^\uE5B3]*\uE5B3)/).flatMap((part) => {
    const inner = withoutMarks(part);
    if (inner === "") return [];
    const tag = part[0] === marks.sup ? "sup" : part[0] === marks.sub ? "sub" : undefined;
    if (!tag || inner.trim() === "") return write(inner);
    return [
      { type: "html", value: `<${tag}>` },
      ...write(inner),
      { type: "html", value: `</${tag}>` },
    ];
  });
}

const textOf = (element: string): [open: string, text: string] => {
  const at = element.indexOf(">") + 1;
  return [element.slice(0, at), element.slice(at, element.lastIndexOf("</"))];
};

/** Marks the text of WordprocessingML runs set as superscript or subscript. */
function markWord(xml: string): string {
  if (!xml.includes("<w:vertAlign")) return xml;
  let script: Script | undefined;
  let run = false;
  return xml.replace(
    /<w:r[ >]|<\/w:r>|<w:vertAlign [^<>]*>|<w:t(?: [^<>]*)?>[^<]*<\/w:t>/g,
    (token) => {
      if (token.startsWith("<w:t")) {
        const [open, text] = textOf(token);
        return script ? `${open}${marked(script, text)}</w:t>` : token;
      }
      // The same setting on a paragraph's own mark, outside a run, says nothing of the text.
      if (token.startsWith("<w:v")) {
        const value = /"(super|sub)script"/.exec(token)?.[1];
        if (run) script = value === "super" ? "sup" : value === "sub" ? "sub" : undefined;
        return token;
      }
      run = token !== "</w:r>";
      script = undefined;
      return token;
    },
  );
}

/** Marks the text of DrawingML runs, as in slides, that stand above or below the line. */
export function markDrawing(xml: string): string {
  if (!xml.includes("baseline=")) return xml;
  let script: Script | undefined;
  return xml.replace(/<a:r>|<a:rPr [^<>]*>|<a:t>[^<]*<\/a:t>/g, (token) => {
    if (token === "<a:r>") script = undefined;
    else if (token.startsWith("<a:rPr")) {
      const baseline = Number(/ baseline="(-?\d+)"/.exec(token)?.[1] ?? 0);
      script = baseline > 0 ? "sup" : baseline < 0 ? "sub" : undefined;
    } else if (script) {
      const [open, text] = textOf(token);
      return `${open}${marked(script, text)}</a:t>`;
    }
    return token;
  });
}

/** The text styles of OpenDocument parts that stand above or below the line. */
function odfScripts(parts: string[]): Map<string, Script> {
  const found = new Map<string, Script>();
  for (const xml of parts) {
    let name: string | undefined;
    for (const [token] of xml.matchAll(/<style:style [^<>]*>|<style:text-properties [^<>]*>/g)) {
      if (token.startsWith("<style:style")) {
        name = / style:name="([^"]*)"/.exec(token)?.[1];
      } else {
        const at = / style:text-position="(super|sub|-?\d)/.exec(token)?.[1];
        if (!name || !at || at === "0") continue;
        found.set(name, at === "sub" || at.startsWith("-") ? "sub" : "sup");
      }
    }
  }
  return found;
}

function markOdf(xml: string, styles: Map<string, Script>): string {
  if (styles.size === 0) return xml;
  return xml.replace(
    /<text:span text:style-name="([^"<>]*)">([^<]+)<\/text:span>/g,
    (span, style: string, text: string) => {
      const script = styles.get(style);
      return script
        ? `<text:span text:style-name="${style}">${marked(script, text)}</text:span>`
        : span;
    },
  );
}

/** Takes out OpenDocument comments, which would otherwise be read as part of their sentence. */
function withoutAnnotations(xml: string): { xml: string; count: number } {
  const kept: string[] = [];
  let at = 0;
  let count = 0;
  for (;;) {
    const start = xml.indexOf("<office:annotation ", at);
    const bare = xml.indexOf("<office:annotation>", at);
    const open = start < 0 ? bare : bare < 0 ? start : Math.min(start, bare);
    const close = open < 0 ? -1 : xml.indexOf("</office:annotation>", open);
    if (close < 0) break;
    kept.push(xml.slice(at, open));
    at = close + "</office:annotation>".length;
    count++;
  }
  return { xml: count === 0 ? xml : kept.join("") + xml.slice(at), count };
}

/** Takes out the text that RTF marks as deleted: the rest of each group after `\deleted`. */
export function withoutRtfDeletions(bytes: Uint8Array): Uint8Array {
  const rtf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  if (!rtf.includes("\\deleted")) return bytes;
  const kept: string[] = [];
  let from = 0;
  let depth = 0;
  let deletedAt: number | undefined;
  const token = /\\bin(\d+) ?|\\deleted0?(?![a-z0-9])|\\[\s\S]|[{}]/g;
  for (let m = token.exec(rtf); m; m = token.exec(rtf)) {
    // Raw bytes may look like anything.
    if (m[1] !== undefined) token.lastIndex += Number(m[1]);
    else if (m[0] === "{") depth++;
    else if (m[0] === "}") {
      if (depth === deletedAt) {
        from = m.index;
        deletedAt = undefined;
      }
      depth--;
    } else if (m[0] === "\\deleted0") {
      if (depth === deletedAt) {
        from = m.index;
        deletedAt = undefined;
      }
    } else if (m[0] === "\\deleted" && deletedAt === undefined) {
      kept.push(rtf.slice(from, m.index));
      deletedAt = depth;
    }
  }
  if (deletedAt === undefined) kept.push(rtf.slice(from));
  return Buffer.from(kept.join(""), "latin1");
}

/** The file to give to anydoc, and how many comments it had. The input is returned when nothing changes. */
export function prepareOffice(
  bytes: Uint8Array,
  kind: "word" | "odf",
): { bytes: Uint8Array; comments: number } {
  const read = (name: string, files: Record<string, Uint8Array>) =>
    strFromU8(files[name] ?? new Uint8Array());
  if (kind === "word") {
    const parts = unzipSync(bytes, {
      filter: (f) => f.name === "word/document.xml" || f.name === "word/comments.xml",
    });
    const comments = read("word/comments.xml", parts).match(/<w:comment /g)?.length ?? 0;
    const xml = read("word/document.xml", parts);
    const changed = anyMark.test(xml) ? xml : markWord(xml);
    if (changed === xml) return { bytes, comments };
    return { bytes: repacked(bytes, { "word/document.xml": changed }), comments };
  }
  const parts = unzipSync(bytes, {
    filter: (f) => f.name === "content.xml" || f.name === "styles.xml",
  });
  const xml = read("content.xml", parts);
  const { xml: plain, count } = withoutAnnotations(xml);
  const changed = anyMark.test(xml)
    ? plain
    : markOdf(plain, odfScripts([read("styles.xml", parts), plain]));
  return {
    bytes: changed === xml ? bytes : repacked(bytes, { "content.xml": changed }),
    comments: count,
  };
}

function repacked(bytes: Uint8Array, changed: Record<string, string | Uint8Array>): Uint8Array {
  const files = unzipSync(bytes);
  for (const [name, xml] of Object.entries(changed))
    files[name] = typeof xml === "string" ? strToU8(xml) : xml;
  return zipSync(files, { level: 0 });
}

/**
 * Anydoc drops an image-only heading if the book lacks the image. Keep the
 * boundary with a text run that scripts and plain both strip on the way out.
 */
export function prepareEpub(bytes: Uint8Array): Uint8Array {
  const chapters = unzipSync(bytes, { filter: (file) => /\.x?html?$/i.test(file.name) });
  // Match ASCII markup byte for byte so the XML declaration still applies.
  const marker = `&#${marks.end.charCodeAt(0)};`;
  const changed: Record<string, Uint8Array> = {};
  for (const [name, data] of Object.entries(chapters)) {
    const xml = strFromU8(data, true);
    const marked = xml.replace(/(<h[1-6]\b[^<>]*>\s*)(?=<img\b)/gi, `$1${marker}`);
    if (marked !== xml) changed[name] = strToU8(marked, true);
  }
  return Object.keys(changed).length ? repacked(bytes, changed) : bytes;
}
