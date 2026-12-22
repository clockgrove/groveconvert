/**
 * Writes `benchmark/files/` from `cases.ts`. It needs LibreOffice (`soffice`), Chromium (`CHROMIUM`,
 * default `chromium`) and ImageMagick (`convert`), so the files are committed and this runs only
 * when a case changes: `node benchmark/generate.ts`, then `pnpm benchmark --update`.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Block, type Case, cases } from "./cases.ts";

const out = fileURLToPath(new URL("files/", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "benchmark-"));
const chromium = process.env.CHROMIUM ?? "chromium";
const run = (command: string, args: string[]) =>
  execFileSync(command, args, { cwd: work, stdio: ["ignore", "ignore", "inherit"] });

const caseOf = (id: string): Case => {
  const found = cases.find((c) => c.id === id);
  if (!found) throw new Error(`no case ${id}`);
  return found;
};
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

// HTML, printed by Chromium.

const htmlBlock = (b: Block): string => {
  if ("h" in b) return `<h${b.h}>${b.text}</h${b.h}>`;
  if ("p" in b) return `<p>${b.p}</p>`;
  if ("list" in b) return `<ul>${b.list.map((i) => `<li>${i}</li>`).join("")}</ul>`;
  const [head = [], ...rows] = b.table;
  const row = (cells: string[], tag: string) =>
    `<tr>${cells.map((c) => `<${tag}>${c}</${tag}>`).join("")}</tr>`;
  return `<table${b.ruled ? ' class="ruled"' : ""}><thead>${row(head, "th")}</thead><tbody>${rows.map((r) => row(r, "td")).join("")}</tbody></table>`;
};

const css = `@page{size:A4;margin:20mm}body{font:11pt/1.45 Carlito,sans-serif;margin:0}
section+section{break-before:page}h1{font-size:20pt}h2{font-size:14pt}h3{font-size:12pt}
table{border-collapse:collapse;margin:4mm 0}th,td{padding:1.2mm 4mm;text-align:left}
.ruled th,.ruled td{border:0.3mm solid #333}.columns{columns:2;column-gap:10mm}
h1{column-span:all}`;

const page = (c: Case, extra = "", className = "") =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${c.id}</title><style>${css}${extra}</style></head><body class="${className}">${c.parts
    .map((p) => `<section>${p.blocks.map(htmlBlock).join("\n")}</section>`)
    .join("\n")}</body></html>`;

function print(name: string, html: string): void {
  writeFileSync(join(work, `${name}.html`), html);
  const flags = ["--headless", "--no-sandbox", "--no-pdf-header-footer"];
  run(chromium, [...flags, `--print-to-pdf=${out}${name}.pdf`, `${name}.html`]);
}

/** One image of a page at about 150 dots per inch, as a scanner makes it. */
function scan(name: string, c: Case, part: number, className = ""): string {
  const only = { ...c, parts: c.parts.slice(part, part + 1) };
  writeFileSync(join(work, `${name}.html`), page(only, "body{padding:20mm;zoom:1.55}", className));
  const png = join(work, `${name}.png`);
  const flags = ["--headless", "--no-sandbox", "--hide-scrollbars", "--window-size=1240,1754"];
  run(chromium, [...flags, `--screenshot=${png}`, `${name}.html`]);
  return png;
}

// Flat OpenDocument, which LibreOffice saves in the Office formats.

const spans = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/<(b|i|sup)>/g, '<text:span text:style-name="$1">')
    .replace(/<\/(?:b|i|sup)>/g, "</text:span>");

const odfTable = (name: string, rows: string[][], cell: (c: string) => string) =>
  `<table:table table:name="${name}"><table:table-column table:number-columns-repeated="${rows[0]?.length ?? 1}"/>${rows
    .map((r) => `<table:table-row>${r.map(cell).join("")}</table:table-row>`)
    .join("")}</table:table>`;

const textCell = (c: string) =>
  `<table:table-cell office:value-type="string"><text:p>${escape(c)}</text:p></table:table-cell>`;

const list = (items: string[]) =>
  `<text:list>${items.map((i) => `<text:list-item><text:p>${spans(i)}</text:p></text:list-item>`).join("")}</text:list>`;

const namespaces = [
  "office:office",
  "text:text",
  "table:table",
  "style:style",
  "number:datastyle",
  "presentation:presentation",
  "draw:drawing",
]
  .map((n) => n.split(":"))
  .map(([prefix, name]) => `xmlns:${prefix}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`)
  .concat(
    'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"',
    'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"',
  )
  .join(" ");

const flat = (kind: string, styles: string, body: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><office:document ${namespaces} office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.${kind}">${styles}<office:body>${body}</office:body></office:document>`;

function odfText(c: Case): string {
  const [header, footer] = c.running ?? [];
  const styles =
    `<office:styles>${[1, 2, 3].map((n) => `<style:style style:name="Heading_20_${n}" style:display-name="Heading ${n}" style:family="paragraph" style:default-outline-level="${n}"><style:text-properties fo:font-size="${22 - n * 4}pt" fo:font-weight="bold"/></style:style>`).join("")}</office:styles>` +
    `<office:automatic-styles><style:style style:name="b" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style><style:style style:name="i" style:family="text"><style:text-properties fo:font-style="italic"/></style:style><style:style style:name="sup" style:family="text"><style:text-properties style:text-position="super 58%"/></style:style>` +
    `<style:style style:name="break" style:family="paragraph" style:parent-style-name="Heading_20_%"><style:paragraph-properties fo:break-before="page"/></style:style><style:page-layout style:name="pm"><style:page-layout-properties fo:page-width="21cm" fo:page-height="29.7cm" fo:margin="2cm"/><style:header-style/><style:footer-style/></style:page-layout></office:automatic-styles>` +
    `<office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm">${header ? `<style:header><text:p>${header}</text:p></style:header>` : ""}${footer ? `<style:footer><text:p>${footer}</text:p></style:footer>` : ""}</style:master-page></office:master-styles>`;
  const body = c.parts
    .map((part, n) =>
      part.blocks
        .map((b, i) => {
          if ("h" in b) {
            const style = n > 0 && i === 0 ? "break" : `Heading_20_${b.h}`;
            return `<text:h text:style-name="${style}" text:outline-level="${b.h}">${spans(b.text)}</text:h>`;
          }
          if ("p" in b) return `<text:p>${spans(b.p)}</text:p>`;
          if ("list" in b) return list(b.list);
          return odfTable(`T${n}${i}`, b.table, textCell);
        })
        .join(""),
    )
    .join("");
  const level = String((c.parts[1]?.blocks[0] as { h?: number } | undefined)?.h ?? 1);
  return flat(
    "text",
    styles.replace("Heading_20_%", `Heading_20_${level}`),
    `<office:text>${body}</office:text>`,
  );
}

/** A typed cell: the value, and the number format that shows it as the case says. */
function sheetCell(c: string): string {
  const cell = (style: string, value: string) =>
    `<table:table-cell table:style-name="${style}" ${value}><text:p>${c}</text:p></table:table-cell>`;
  const float = (n: string | number) => `office:value-type="float" office:value="${n}"`;
  if (/^\$[\d,.]+$/.test(c)) return cell("money", float(c.replace(/[$,]/g, "")));
  if (/^[\d.]+%$/.test(c)) {
    return cell(
      "share",
      `office:value-type="percentage" office:value="${Number.parseFloat(c) / 100}"`,
    );
  }
  if (/^\d{4}-\d\d-\d\d$/.test(c))
    return cell("day", `office:value-type="date" office:date-value="${c}"`);
  const time = /^(\d\d):(\d\d):(\d\d)$/.exec(c);
  if (time) {
    return cell(
      "clock",
      `office:value-type="time" office:time-value="PT${time[1]}H${time[2]}M${time[3]}S"`,
    );
  }
  if (/^0\d{4}$/.test(c)) return cell("code", float(Number(c)));
  if (/^\d[\d,]*$/.test(c)) return cell("count", float(c.replace(/,/g, "")));
  return textCell(c);
}

const numberStyles = (() => {
  const digits = (attributes: string) =>
    `<number:number number:min-integer-digits="1" ${attributes}/>`;
  const styles: Record<string, string> = {
    money: `<number:number-style style:name="N-money"><number:text>$</number:text>${digits('number:decimal-places="2" number:min-decimal-places="2" number:grouping="true"')}</number:number-style>`,
    share: `<number:percentage-style style:name="N-share">${digits('number:decimal-places="1" number:min-decimal-places="1"')}<number:text>%</number:text></number:percentage-style>`,
    day: `<number:date-style style:name="N-day"><number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/></number:date-style>`,
    clock: `<number:time-style style:name="N-clock"><number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/><number:text>:</number:text><number:seconds number:style="long"/></number:time-style>`,
    code: `<number:number-style style:name="N-code"><number:number number:decimal-places="0" number:min-integer-digits="5"/></number:number-style>`,
    count: `<number:number-style style:name="N-count">${digits('number:decimal-places="0" number:grouping="true"')}</number:number-style>`,
  };
  const cells = Object.keys(styles).map(
    (n) =>
      `<style:style style:name="${n}" style:family="table-cell" style:data-style-name="N-${n}"/>`,
  );
  return `<office:automatic-styles>${Object.values(styles).join("")}${cells.join("")}</office:automatic-styles>`;
})();

const odfSheets = (c: Case) =>
  flat(
    "spreadsheet",
    numberStyles,
    `<office:spreadsheet>${c.parts.map((p) => p.blocks.map((b) => ("table" in b ? odfTable(p.name ?? "", b.table, sheetCell) : "")).join("")).join("")}</office:spreadsheet>`,
  );

const odfSlides = (c: Case) =>
  flat(
    "presentation",
    `<office:automatic-styles><style:page-layout style:name="pm"><style:page-layout-properties fo:page-width="28cm" fo:page-height="15.75cm"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="pm"/></office:master-styles>`,
    `<office:presentation>${c.parts
      .map((part, n) => {
        const frames = part.blocks.map((b, i) => {
          const box = `svg:x="2cm" svg:y="${1 + i * 3.5}cm" svg:width="24cm" svg:height="${i === 0 ? 2.5 : 9}cm"`;
          if ("table" in b)
            return `<draw:frame ${box}>${odfTable("t", b.table, textCell)}</draw:frame>`;
          const kind = "h" in b ? "title" : "p" in b ? "subtitle" : "outline";
          const text = "h" in b ? b.text : "p" in b ? b.p : "";
          const body = "list" in b ? list(b.list) : `<text:p>${text}</text:p>`;
          return `<draw:frame presentation:class="${kind}" ${box}><draw:text-box>${body}</draw:text-box></draw:frame>`;
        });
        return `<draw:page draw:name="s${n + 1}" draw:master-page-name="Default">${frames.join("")}</draw:page>`;
      })
      .join("")}</office:presentation>`,
  );

function office(name: string, extension: string, xml: string, formats: string[]): void {
  writeFileSync(join(work, `${name}.${extension}`), xml);
  for (const format of formats) {
    run("soffice", [
      `-env:UserInstallation=file://${work}/profile`,
      "--headless",
      "--convert-to",
      format,
      "--outdir",
      out,
      `${name}.${extension}`,
    ]);
  }
}

mkdirSync(out, { recursive: true });
try {
  print("invoices", page(caseOf("invoices")));
  print("paper", page(caseOf("paper"), "", "columns"));
  print("statement", page(caseOf("statement")));
  print("ledger", page(caseOf("ledger")));

  office("invoices", "fodt", odfText(caseOf("invoices")), ["docx"]);
  office("policy", "fodt", odfText(caseOf("policy")), ["docx", "doc", "odt", "rtf", "pdf"]);
  office("workbook", "fods", odfSheets(caseOf("workbook")), ["xlsx", "xls", "ods"]);
  office("deck", "fodp", odfSlides(caseOf("deck")), ["pptx", "ppt", "odp", "pdf"]);

  const pages = [0, 1].map((n) => scan(`invoice${n}`, caseOf("invoices"), n));
  const grey = ["-colorspace", "Gray"];
  const jpeg = [...grey, "-quality", "80"];
  const density = ["-density", "150", "-units", "PixelsPerInch"];
  run("convert", [
    ...pages,
    ...grey,
    ...density,
    "-compress",
    "LZW",
    join(out, "invoices-scan.tif"),
  ]);
  run("convert", [
    scan("paper-scan", caseOf("paper"), 0, "columns"),
    ...jpeg,
    join(out, "paper-scan.jpg"),
  ]);
  run("convert", [
    scan("statement-scan", caseOf("statement"), 0),
    ...jpeg,
    join(out, "statement-scan.jpg"),
  ]);
  const letter = scan("letter", caseOf("letter"), 0);
  run("convert", [letter, ...jpeg, join(out, "letter-scan.jpg")]);
  run("convert", [letter, "-rotate", "90", ...jpeg, join(out, "letter-sideways.jpg")]);
  run("convert", [
    ...[letter, "-background", "white", "-rotate", "1.2", "-blur", "0x0.6", "-seed", "7"],
    ...["-attenuate", "0.35", "+noise", "Gaussian", ...grey, "-quality", "60"],
    join(out, "letter-crooked.jpg"),
  ]);

  const [header, footer] = caseOf("policy").running ?? [];
  writeFileSync(
    join(out, "policy.html"),
    `${page(caseOf("policy"))
      .replace(/<body[^>]*>/, `$&<header>${header}</header>`)
      .replace("</body>", `<footer>${footer}</footer></body>`)}\n`,
  );
  const inner = (caseOf("newsletter").parts[0]?.blocks ?? []).map(
    (b) => `<tr><td align="left">${htmlBlock(b)}</td></tr>`,
  );
  const mail = `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Shipped</title></head><body><table width="100%"><tr><td align="center"><table width="600">\n${inner.join("\n")}\n</table></td></tr></table></body></html>\n`;
  writeFileSync(join(out, "newsletter.html"), mail);
  writeFileSync(
    join(out, "newsletter.eml"),
    `From: Shop <orders@example.com>\nTo: Priya <priya@example.com>\nSubject: Shipped\nDate: Tue, 14 Apr 2026 09:00:00 +0000\nMIME-Version: 1.0\nContent-Type: text/html; charset=utf-8\n\n${mail}`,
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
