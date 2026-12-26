import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { z } from "zod";

const nonempty = z.string().trim().min(1);
const definition = z.strictObject({
  schema_version: z.literal("1.1"),
  name: z.string().regex(/^(route|task)-[a-z0-9-]+$/),
  tags: z.tuple([nonempty]),
  execution: z.strictObject({
    prompt: nonempty,
    max_turns: z.number().int().positive(),
    allowed_tools: z.tuple([
      z.literal("Skill"),
      z.literal("Read"),
      z.literal("Glob"),
      z.literal("Grep"),
    ]),
  }),
  graders: z.array(z.unknown()).nonempty(),
});

test("plugin eval cases cover shipped skills with valid routing and task graders", () => {
  const plugin = JSON.parse(readFileSync(".claude-plugin/plugin.json", "utf8"));
  assert.equal(plugin.name, "groveconvert");
  const skills = readdirSync("skills").sort();
  for (const skill of skills) {
    const source = readFileSync(`skills/${skill}/SKILL.md`, "utf8");
    assert.equal(parse(source.split("---")[1] ?? "").name, skill);
  }
  const routes: string[] = [];
  const tasks = new Set<string>();
  const prompts = new Set<string>();
  for (const folder of readdirSync("evals").sort()) {
    if (folder === "README.md" || folder === "report.jq" || folder === "results") continue;
    const dir = `evals/${folder}`;
    assert.deepEqual(readdirSync(dir), ["case.yaml"], dir);
    const data = definition.parse(parse(readFileSync(`${dir}/case.yaml`, "utf8")));
    assert.equal(data.name, folder);
    assert(!prompts.has(data.execution.prompt), folder);
    prompts.add(data.execution.prompt);
    const [expected] = data.tags;
    if (folder.startsWith("route-")) {
      assert(expected === "none" || skills.includes(expected), folder);
      routes.push(expected);
      assert.deepEqual(
        data.graders,
        skills.map((skill) => ({
          name: skill,
          type: "tool_used",
          tool: "Skill",
          input_match: String.raw`"skill"\s*:\s*"(?:groveconvert:)?${skill}"`,
          ...(expected === skill ? { min: 1 } : { min: 0, max: 0 }),
        })),
        folder,
      );
    } else {
      assert(skills.includes(expected), folder);
      tasks.add(expected);
      const [grader] = z
        .tuple([
          z.strictObject({
            name: nonempty,
            type: z.literal("regex"),
            target: z.literal("last_message"),
            pattern: nonempty,
          }),
        ])
        .parse(data.graders);
      const answer = new RegExp(grader.pattern);
      assert(!answer.test("") && !answer.test("[]"), folder);
    }
  }
  assert.deepEqual([...tasks].sort(), skills);
  assert.deepEqual([...new Set(routes)].sort(), [...skills, "none"].sort());
  assert(routes.length >= 20);
  assert(Math.abs(routes.filter((skill) => skill === "none").length * 2 - routes.length) <= 2);
});
