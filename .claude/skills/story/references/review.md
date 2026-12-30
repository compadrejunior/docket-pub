# Stage: review

Decide whether an item in `1. TODO` is ready to plan. The output is either `stage: reviewed` or a clear statement of what is missing.

Run this stage in plan mode, and leave it with `ExitPlanMode` when the findings and questions are ready. Nothing in the item file is edited until the user has answered the questions and approved the result. If the current branch is protected, ask the user to switch to a working branch before the edits at the end, because the hook blocks them.

## Review

Delegate the reading to the `item-reviewer` agent, giving it only the item id. It judges the item in a fresh context, against the code, the other items and the decisions, and changes nothing. What it looks for is defined in [its definition](../../../agents/item-reviewer.md). If agents are not available in this client, follow that file yourself and say the review was not independent.

## Questions

Put each finding to the user with `AskUserQuestion`, batching related ones: the quoted passage and why it matters in the question, the reviewer's options as the choices, the recommended one first. Use the vocabulary of the business, not of the code. Drop a finding only when the files show it is wrong, and say which and why. Do not edit the item while questions are open, and apply only what the user answered.

## Outcome

When every question is answered, or there were no findings, apply the agreed edits to the item, then:

```bash
node scripts/pm/item-transition.mjs <ID> --stage reviewed --note "Review complete"
```

If the item is not ready and will not be after this conversation, leave it without a stage, say exactly what is missing, and stop. Do not mark it reviewed to keep the flow moving.
