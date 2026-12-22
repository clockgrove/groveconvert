import { Registry } from "../registry.ts";
import { anydocConverter } from "./anydoc.ts";
import { archiveConverter } from "./archive.ts";
import { articleConverter } from "./article.ts";
import { calendarConverter } from "./calendar.ts";
import { captionsConverter } from "./captions.ts";
import { csvConverter } from "./csv.ts";
import { emailConverter } from "./email.ts";
import { htmlConverter } from "./html.ts";
import { liteparseConverter } from "./liteparse.ts";
import { markdownConverter } from "./markdown.ts";
import { pdfConverter } from "./pdf.ts";
import { textConverter } from "./text.ts";
import { xlsxConverter } from "./xlsx.ts";

export const builtinConverters = [
  markdownConverter,
  htmlConverter,
  articleConverter,
  csvConverter,
  xlsxConverter,
  captionsConverter,
  liteparseConverter,
  pdfConverter,
  anydocConverter,
  emailConverter,
  textConverter,
  calendarConverter,
  archiveConverter,
];

/** A registry with every built-in converter. */
export function defaultRegistry(): Registry {
  return new Registry(builtinConverters);
}

export {
  anydocConverter,
  archiveConverter,
  articleConverter,
  calendarConverter,
  captionsConverter,
  csvConverter,
  emailConverter,
  htmlConverter,
  liteparseConverter,
  markdownConverter,
  pdfConverter,
  textConverter,
  xlsxConverter,
};
