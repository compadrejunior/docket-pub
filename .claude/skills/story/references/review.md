# Stage: review

Decide whether an item in `1. TODO` is ready to plan. The output is either `stage: reviewed` or a clear statement of what is missing.

Run this stage in plan mode, and leave it with `ExitPlanMode` when the findings and questions are ready. Nothing in the item file is edited until the user has answered the questions and approved the result. If the current branch is protected, ask the user to switch to a working branch before the edits at the end, because the hook blocks them.

## Checklist

Read the item, its epic row in `docs/project/epics.md`, the items it depends on, and any decision in `docs/decisions/` it references. Then look for:

- **Inconsistencies**: criteria that contradict each other, or the body contradicting the frontmatter.
- **Ambiguities**: a word two reasonable people would build differently. Quote it.
- **Functional gaps**: a criterion that implies behaviour no other criterion covers, such as an error path, an empty state or a permission rule.
- **Business gaps**: a missing reason, audience or success measure.
- **Metadata**: `size` that looks wrong for the described work, a `depends_on` that is missing or unnecessary, an `epic` that does not match, `priority` and `mvp` that were never assessed.
- **Criteria shape**: every checkbox has exactly one Gherkin scenario. Run `node scripts/sdlc/item-readiness.mjs <ID>` and report its output.

## Questions

Turn every finding into a question for the user, in the vocabulary of the business, not of the code. Ask with `AskUserQuestion`, batching related findings, and offer a recommended answer first. Do not edit the item while questions are open.

## Outcome

When every question is answered, apply the agreed edits to the item, then:

```bash
node scripts/pm/item-transition.mjs <ID> --stage reviewed --note "Review complete"
```

If the item is not ready and will not be after this conversation, leave it without a stage, say exactly what is missing, and stop. Do not mark it reviewed to keep the flow moving.
