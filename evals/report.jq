def rate:
  "\(map(select(.loaded)) | length)/\(length)";

def observations:
  .graders[] as $rule
  | .arms.with[]
  | ((.graders // []) | map(select(.name == $rule.name)) | first) as $result
  | ($rule.config.min == 1) as $expected
  | (if ($result.passed | type) == "boolean" then $result.passed
     elif ($result.score | type) == "number" then $result.score == 1
     elif .error then empty
     else error("Missing verdict for " + $rule.name) end) as $passed
  | {skill: $rule.name, expected: $expected, loaded: ($expected == $passed)};

if .partial or (.cases | length == 0) or
   any(.cases[]; (.arms.with | length == 0) or (.arms.without | length == 0)
       or any(.arms[][]; .aborted))
then error("Incomplete evaluation. Inspect Claude's report.")
else
  "Model  \(.suite.modelOverride)",
  "Skill  loaded when expected  loaded when unexpected",
  ([.cases[] | select(.name | startswith("route-")) | observations]
   | group_by(.skill)[]
   | "\(.[0].skill)  \(map(select(.expected)) | rate)  \(map(select(.expected | not)) | rate)"),
  "Task  with  without",
  (.cases[] | select(.name | startswith("task-"))
   | "\(.name)  \(.aggregates.score // "ungraded")  \(.aggregates.scoreWithout // "ungraded")"),
  (.cases[] as $case
   | $case.arms | to_entries[] as $arm
   | $arm.value[] | select(.error)
   | "Error  \($case.name)  \($arm.key)  \(.error)")
end
