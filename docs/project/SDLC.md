# Development lifecycle

How work moves through Docket, end to end. This describes the process; the mechanics of
each frontmatter field live in [backlog.md](backlog.md), and the agent-facing rules live in
[.claude/rules/stories-and-plans.md](../../.claude/rules/stories-and-plans.md).

## The shape of it

```
epics ─────┐
           ├──> story files ──> generator ──> dashboard / roadmap / backlog
git repo ──┘         │                              │
                     └──────────> Jira <────────────┘
                     └──────────> Confluence
```

One authored corpus, several derived views. Every view is regenerated rather than edited,
which is what keeps them from disagreeing.

## Driving it with `/story`

The `/story` skill is the single entry point for everything below. It reads an item's folder
and stage, loads the one guide for that point in the lifecycle, runs it, and routes into the
next. The exact stage table, the invariants that hold across every stage, and the user's
decision points are all in [.claude/skills/story/SKILL.md](../../.claude/skills/story/SKILL.md);
what follows here is the same lifecycle told as prose, and `story-start` and `story-done`
remain as shortcuts held to the same rules.

## 1. Define the epic taxonomy

Each epic is a file, `docs/epics/EP-001_<slug>.md`, with a unique title and the business capability it delivers. Every story names its epic by id in `parent:`, or generation fails.

That strictness is deliberate. Free-text epics drift into near-duplicates — "Reporting", "Reports", "Reporting & Analytics" — and once they do, no rollup means anything. Adding an epic should be a decision, so it is a new file.

Nobody sets an epic's status: it is computed from its stories (see [backlog.md](backlog.md#epics)), and an override has to say why.

## 2. Write the story

A new item starts in `docs/stories/1. TODO/` with complete frontmatter: `id`, `type`, `title`,
`parent`, `size`, `priority`, `mvp`, and `depends_on` if it needs something first. A story is
`US-`, a bug `BUG-`, a task `TK-`, and `node scripts/pm/next-id.mjs <type>` hands out the next
free number. The story template under `.claude/skills/story/references/` pairs every acceptance
criterion with exactly one Gherkin scenario.

An item is not ready to start until its acceptance criteria are concrete enough that someone
else could tell whether they were met. `node scripts/sdlc/item-readiness.mjs <ID>` checks the
structure: each criterion has a scenario, and nothing still says "needs analysis". Incomplete
frontmatter or vague criteria mean the item is not ready, which is a fact worth recording
rather than working around.

Then validate and sync, so the new item appears everywhere:

```bash
node scripts/pm/sync-all.mjs
```

## 3. Pick what to work on

`docs/project/backlog.html` answers this directly. It shows which stories are **Ready**,
meaning every dependency is Done, and which are **Blocked**, along with what is blocking
them. A story with a long `depended_by` list is a bottleneck: finishing it unblocks
everything listed.

Readiness is computed, never declared, so it cannot go stale the moment a blocker closes.

## 4. Plan it

For anything that changes code or content, write a plan first. A plan lives at
`docs/plans/<ID>_<slug>_plan.md`, slices the work into layers that each build, test and commit
alone, says in a Scope table what is and is not being done and why, and lists every commitment
it does not build together with the item that owns it. `node scripts/sdlc/check-plan.mjs`
validates the shape, and the transition script refuses `stage: planned` without a valid plan.
The plan is what a reviewer later checks the finished branch against.

The item stays in TODO while it is planned, because planning is not building and the cycle
time the estimates use should not include the wait. Approving a plan is also when the branch is created, named for the item (`feature/us-5-csv-export`) so plan conformance can find the plan. Who creates it depends on `agent.autonomy`: with `autonomous`, the default, Claude does; with `ask`, only on your yes.

## 5. Do the work

The build starts when the first code is written. `/story-start US-003`, or the build stage of
`/story`, moves the file to `2. DOING`, sets `stage: building`, and stamps `started` with
today's date and `date_confidence: exact`. This is the one moment `started` is stamped, so
`started` means the first build and not the day a plan was approved. A story that was never
reviewed or planned is refused unless you pass a `--skip` reason, which is recorded.

Intermediate states — planned, code complete, testing, blocked — do **not** get folders and do
not move the file. Where one is worth recording, it is the optional `stage` field (`reviewed`
and `planned` in TODO, `building` and `code-complete` in DOING), set by
`item-transition.mjs --stage <name>`, so it cannot disagree with the folder. There is no
"in review" stage: the item reaches DONE inside its pull request, so review is a state of the
pull request.

Implement one layer at a time and commit each. When the project has declared stacks under
`gates` in `docket.config.json`, `node scripts/sdlc/gate.mjs unit` runs each touched stack's
tests and records the result against a hash of that stack's current content, and two read-only
agents review the change in a fresh context: `code-reviewer` judges the diff against the
acceptance criteria, and `plan-conformance-reviewer` checks the branch against the plan and
nothing else. Each ends with a `VERDICT:` line that the orchestrating session records. Because
results are keyed by content, any later edit turns every earlier approval back into "not run",
so nothing has to remember to invalidate anything. Gates only warn until `gates.enforce` is
turned on.

Two branches that each move an item conflict in the generated views. `node scripts/pm/update-from-base.mjs` merges the base branch and regenerates them, and stops if something a person wrote conflicts. `item-transition.mjs --commit` records a move, its plan and the views in one commit, or changes nothing.

## 6. Ship it

Shipping moves the item to DONE inside the branch and opens the pull request, so the pull
request carries its own closure and the base branch never needs a follow-up commit just to
record it. Before that, be honest about what "done" rested on. If something in the acceptance
criteria was not verified, say so. A dashboard is only worth having if the numbers in it are
true. `/story-done US-003` does the move: it stamps `completed` (the ship date, not the merge
date) and clears the stage, and `date_confidence` is `exact` only when `started` is real and was
itself exact. The sync that follows leaves Jira and Confluence alone, because Jira must not show
Done before the change is merged.

Then the branch is pushed (a hook checks the gates first when `gates.enforce` is on) and `/open-pr` opens the pull request. With `agent.autonomy: autonomous` this happens without a question, except when gates are unmet or a criterion was not verified; with `ask` it waits for your go-ahead. `/open-pr` handles GitHub and Bitbucket, checks the gates itself before opening anything, and never merges. The `docs-check` workflow then validates the backlog, the plans and the generated files on the pull request itself. Reviewing and merging are always yours.

## 7. Close it

After the merge, the close stage confirms the pull request really merged, runs
`node scripts/pm/sync-all.mjs` on the base branch so Jira moves to Done and Confluence gets the
documents, and recommends the next item. It edits no file. The sync may rewrite derived state
under `docs/project/jira/`; that rides along with the next change and is never committed
straight to the base branch.

Work that will never be built goes to `4. ARCHIVED` with a reason, never deleted — the decision
not to build something is worth keeping, and a deleted file takes its reasoning with it. The
reason is a required flag on the transition script and is recorded in the story's Status History.
Archived stories are excluded from every percentage but stay visible in the backlog.

A decision that is expensive to reverse gets an ADR in `docs/decisions/` rather than a line in a
story, and `docs/LOCATIONS.md` tells you where to read first for any task.

## 8. Everything else updates itself

Regeneration rewrites the dashboard, roadmap, backlog and metrics, and the close stage's sync
brings Jira and Confluence in line. Progress, the roadmap and the estimates count stories only;
bugs and tasks have their own section on the dashboard and their own cycle times.

## How estimates become real

Each completed story with `exact` dates contributes a cycle-time sample. The interval it
measures is **build to ship**: from `started` (the first code, stamped when the item moves to
DOING) to `completed` (the day it was closed inside its pull request). Time spent in TODO, being
reviewed or planned, and time a pull request waits to merge, are not in it, so the estimates
answer "how long does building this size take", which is the question a plan can act on. Once a size has
enough samples, its estimate switches from the shipped default to the observed median, and
the roadmap's projected dates start reflecting how long work actually takes on this
project rather than how long someone once guessed.

The dashboard also reports **days per point**, so you can check the size you are about to
assign against what that size has genuinely cost.

This only works if `date_confidence` is honest. Backfilled dates must be `approx`, which
excludes them. A handful of guesses marked `exact` would turn the projections into a
fiction that still looks like a measurement — which is worse than having no projection at
all.

## What is authored and what is not

| Authored by a person | Generated |
|---|---|
| `docs/stories/**/*.md` frontmatter and body | `DASHBOARD.md`, `ROADMAP.md` |
| `docs/epics/*.md` | `dashboard.html`, `backlog.html`'s inline CSV |
| `docs/project/backlog.md` | `metrics/*.csv` |
| `docket.config.json` | `jira/state.json`, `confluence/state.json` |

The validator re-derives the date-independent generated files (`metrics/backlog.csv` and the
CSV inlined in `backlog.html`) and byte-compares them against disk, so a hand-edit is
indistinguishable from staleness and both are rejected. The others stamp today's date when they
are generated, so they cannot be compared byte for byte, but they are still derived and are
never edited by hand. If a generated file looks wrong, the defect is in its source.
