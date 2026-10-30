# ADR-0002: Close items inside their pull request, and start the clock at the first build

| | |
|---|---|
| Status | Accepted |
| Decision owner | Project owner |
| Date | 2026-10-30 |
| Supersedes | The lifecycle details in [ADR-0001](ADR-0001-agentic-sdlc-stack-agnostic.md); the rest of ADR-0001 stands |
| Related items | None |

## Context

ADR-0001 imported a lifecycle with a fixed order: review, plan, build, ship, close. Two independent reviews of it, and a check against the code, found that the order could not be carried out as written and lost data in places.

Closing happened after the merge, which meant moving a file on the base branch with nothing to commit it and no branch to commit it on. On a protected base branch it could never be done, and on an unprotected one it left an uncommitted change or a commit nobody had approved.

The plan stage moved an item to DOING at plan approval, so `started` meant "a plan was approved" and the cycle-time estimates included the gap between approving a plan and writing the first line of code. Progress and the estimates also counted bugs and tasks as stories, so a run of small fixes made delivery look faster than it was. And three writers (the transition script, the Jira sync and the skills' hand edits) each applied their own rules to the same fields, one of which overwrote a real start date.

## Decision

An item reaches DONE inside the pull request that delivers it. The ship stage moves the file to `3. DONE` in the branch, records the branch name in the item's history, and syncs only the local files. Jira and Confluence are synced after the merge, by the close stage, which edits no file. The base branch never needs a commit just to record a closure.

Planning keeps the item in TODO, with `stage: planned`. The item moves to DOING when the first code is written, which is when `started` is stamped, so the cycle time the estimates use is build to ship. The `in-review` stage is removed, because an item is already DONE in the branch while its pull request is reviewed and the stage would never exist on the base branch.

The lifecycle order is written once, in `scripts/lib/lifecycle.mjs`, and every writer of folder, stage and dates follows it through one shared planner. A step that skips ahead is refused unless the call carries `--skip "<reason>"`, a step back is refused unless it carries `--reopen`, and both are recorded in the Status History. The Jira sync uses the same planner when Jira is ahead of the repository, so it keeps a real start date instead of overwriting it.

A branch is proposed at plan approval, named for the item, and created only on the user's yes. Progress, the roadmap and the burn-up count stories only. Bugs and tasks have their own dashboard section and their own cycle times.

## Consequences

A closure travels with the change it closes, so the history is one reviewable unit and protected branches work. The cost is that a merge and the record of its closure are no longer separate events: the item says DONE on the branch for as long as the pull request is open, and the Jira transition lags the merge until someone runs the close stage.

The strictness makes shortcuts visible instead of impossible. A one-line fix still goes straight to done, but with a recorded reason, which is the point.

## Accepted debt

`completed` is the ship date, not the merge date. Cycle time therefore excludes the time a pull request waits to be reviewed and merged. If that wait matters to a team, a later change could stamp the merge date from the close stage, at the price of a commit on the base branch that this decision avoids.

The post-merge sync can rewrite derived state under `docs/project/jira/`, which then rides along with the next change instead of being committed on its own. Reopen this if a team wants that state committed at once.

The transition script checks that a plan exists and criteria are ticked, but it cannot check that the work was reviewed or tested. That stays with the gates and the reviewers, and the gates are a cooperative record.

## Follow-on documents

| Document | Why |
|---|---|
| [stories-and-plans.md](../../.claude/rules/stories-and-plans.md) | The agent-facing rules, updated to this lifecycle |
| [SDLC.md](../project/SDLC.md) | The lifecycle in prose |
| [gates.md](../integrations/gates.md) | How gates, protected branches and item types are configured |
