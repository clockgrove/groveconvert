import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const pages = ["README.md", "CONTRIBUTING.md"];
for (const dir of ["docs", "skills"]) {
  for (const file of fs.readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })) {
    if (file.endsWith(".md")) pages.push(path.join(dir, file));
  }
}

const withoutCode = (markdown: string) => markdown.replace(/^(`{3,})[\s\S]*?^\1$/gm, "");

/** The ids GitHub gives a page's headings. */
function headings(file: string): Set<string> {
  const ids = new Set<string>();
  for (const [, title] of withoutCode(fs.readFileSync(file, "utf8")).matchAll(/^#{1,6} (.+)$/gm)) {
    const id = (title as string)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/ /g, "-");
    ids.add(id);
  }
  return ids;
}

test("every link between the docs, the skills and the README leads somewhere", () => {
  const broken: string[] = [];
  for (const page of pages) {
    const file = path.join(root, page);
    const text = withoutCode(fs.readFileSync(file, "utf8"));
    for (const [, link] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/.test(link as string)) continue;
      const [to = "", id] = (link as string).split("#");
      const target = to === "" ? file : path.resolve(path.dirname(file), to);
      if (!fs.existsSync(target) || (id !== undefined && !headings(target).has(id))) {
        broken.push(`${page}: ${link}`);
      }
    }
  }
  assert.deepEqual(broken, []);
});
