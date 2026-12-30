---
name: story
description: Drives one work item (story, bug or task) through its whole lifecycle from a single entry point. Reads the item's folder and stage, loads exactly one stage guide (new, review, plan, build, ship, close) and runs it, then routes into the next stage. Use for "/story US-003", "work on US-003", "pick up the next story", "create a story for ...", "plan US-003", "build US-003", "ship US-003", or when the user names a US-, BUG- or TK- id with a delivery verb.
---

# story

One entry point for the lifecycle of a work item. It exists so that nobody has to remember which skill, script or check comes next: it reads where the item is and does the next thing.

## The lifecycle in one table

| Step | Item position | What records it |
|---|---|---|
| new | `1. TODO`, no stage | the file is created |
| review | `1. TODO`, `reviewed` | `item-transition --stage reviewed` |
| plan | `1. TODO`, `planned`, and a branch named for the item | `--stage planned`, which needs a valid plan file |
| build begins | `2. DOING`, `building`, `started` stamped | `--to doing`, which starts the clock at the first code |
| build ends | `2. DOING`, `code-complete` | `--stage code-complete`, which needs every criterion ticked |
| ship | `3. DONE`, inside the pull request, `completed` stamped | `--to done`, then `sync-all --no-jira` |
| close | nothing moves; the merge is confirmed and Jira and Confluence are synced | `sync-all`, no file edits |

An item reaches DONE inside the pull request that delivers it, so the base branch never needs a follow-up commit just to close an item. Jira is not told it is Done until the merge, which is why ship syncs with `--no-jira` and close runs the full sync afterwards.

## Invariants

These hold in every stage and are the reason this is one skill instead of six.

1. State changes go only through scripts. The folder, `stage` and lifecycle dates are written by `node scripts/pm/item-transition.mjs` and by nothing else, never by hand and never by a hand-written `git mv`. A body that restates status drifts from the folder, and the validator rejects it. The script refuses a step that skips ahead unless you pass `--skip "<reason>"`, and refuses to move backward without `--reopen`; both are recorded in the item's Status History.
2. Re-read durable state at the start of every stage and phase: the item file, its plan, `git log`, and `node scripts/sdlc/gate.mjs status`. Conversation memory is unreliable after compaction, and the files are not.
3. Ask the user only at the decision points each guide names, and say so when you reach one. They are: the answers to review questions, approval of the plan, starting a blocked item, skipping a lifecycle step, the third failed review round, and, only when `agent.autonomy` is `ask`, creating the branch and the go-ahead to push and open the pull request. Between those, decide and proceed.
4. Read `agent.autonomy` in `docket.config.json` before any git action (unset means `autonomous`). With `autonomous`, create the item branch, push it and open its pull request without asking, and say what you did. With `ask`, each of those needs the user's explicit go-ahead for that specific action. In both, never merge, approve, force-push, delete a branch, or push to the base branch or a protected one.
5. If the current branch is listed in `branching.protected`, no stage edits files there, and the hook enforces it. With `autonomous`, create the item branch first (named as the plan stage describes) and carry on; with `ask`, stop and ask the user to switch.
6. Atlassian work follows the route priority in `docket.config.json` (Rovo connector, then the repo-declared MCP Server, then the REST API). The stage guides never pick a route themselves; they call `node scripts/pm/sync-all.mjs`, which does, and which hands off to the sync skills when a client-only route should answer.
7. Report real output. If a gate, a test or a reviewer fails, say so with the output. If a step was skipped, say that and why.

## Routing

Resolve the argument first. An id (`US-003`, `BUG-012`, `TK-004`) names an existing item; free text after `new` names an item to create; no argument means "pick the next one" and sends you to the close guide's recommendation step.

Read the item file and look at its folder and `stage:`, then load exactly one guide from `references/` and follow it:

| Folder | Stage | Guide |
|---|---|---|
| no file yet | | [new](references/new.md) |
| `1. TODO` | none | [review](references/review.md) |
| `1. TODO` | `reviewed` | [plan](references/plan.md) |
| `1. TODO` | `planned` | [build](references/build.md), which moves it to DOING |
| `2. DOING` | `building` | [build](references/build.md), resuming |
| `2. DOING` | none: seeded, or started with a shortcut | [build](references/build.md), after asking whether to plan first or record `--skip` |
| `2. DOING` | `code-complete` | [ship](references/ship.md) |
| `3. DONE` | | [close](references/close.md) |
| `4. ARCHIVED` | | say so and stop; offer the next item |

After a guide finishes and the item has moved to its next position, route again in the same session. Stop when the next step is one of the user's decision points or when the item is closed.

## Shortcuts

`story-start` and `story-done` remain as direct entry points for the plain moves. They call the same transition script and are held to the same rules, so a shortcut that skips a step needs the same `--skip` reason as any other path.

## Templates

[story-template.md](references/story-template.md) and [plan-template.md](references/plan-template.md) are the shapes the validators expect. Copy them rather than recalling them.
