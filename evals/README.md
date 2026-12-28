# Check skill routing and usefulness

From the repository root, use a signed-in Claude Code with [plugin eval](https://code.claude.com/docs/en/plugin-evals) and jq. This uses your Claude allowance. Review the plugin and its skills before running this command. Use a checkout without `node_modules`, such as a new `git worktree`: the command names every folder in it and fails with `E2BIG` when there are thousands. JSON mode cannot prompt for trust, so `--trust-plugin` explicitly trusts this checkout.

```sh
claude plugin eval . --trust-plugin --model claude-sonnet-5-6 --runs 1 --ablation with-without --no-publish --json | jq -er -f evals/report.jq
```

Claude saves the detailed report under `evals/results/`. The summary shows the full model ID and counts Skill calls once per skill per request in the plugin arm. The first fraction counts hits among requests tagged for that skill. The second counts unexpected loads among all other routing requests, including those tagged `none`. A request can trigger several skills. Missed expectations can give Claude a nonzero exit status even when the report is complete.

Check the error lines below the scores before comparing releases. A run can reach its turn limit and still have graded results. The summary includes those verdicts, omits missing routing verdicts from the fractions for errored runs and marks missing task scores as `ungraded`.

The separate task scores are 1 for an exact API answer and 0 otherwise, first with the plugin and then without. These check whether the agent can supply the right integration details from a blank workspace. They do not execute a conversion. The hosted task asks for configuration only. No input files or provider keys are needed.

Add one folder per request with a `case.yaml`. Use a `route-` name and a Skill grader per shipped skill, or a `task-` name and a final-answer regex. Tag the case with the intended skill or, for a near miss, `none`.
