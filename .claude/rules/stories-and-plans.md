---
description: Story, plan, lifecycle and decision conventions for Docket's items, scripts and configuration
paths:
  - "docs/stories/**"
  - "docs/plans/**"
  - "docs/decisions/**"
  - "docs/project/**"
  - "scripts/**"
  - ".claude/**"
  - "docket.config.json"
---

# Story conventions

## Frontmatter is the only authored metadata

`docs/stories/**/*.md` frontmatter is the single source of truth. Everything else is
derived from it.

```yaml
---
id: US-003                   # unique across the whole backlog; the prefix must match type
type: story                  # story | bug | task (US- | BUG- | TK-); empty means story
title: "Add CSV export"
epic: Reporting              # MUST match a canonical name in docs/project/epics.md
size: S                      # S | M | L | XL → points 1 | 3 | 5 | 8
priority: medium             # high | medium | low | unset
mvp: no                      # yes | no | (empty when not assessed)
depends_on: [US-002]         # stories this one needs FIRST; [] when none
started:                     # the first build: stamped when the item moves to 2. DOING
completed:                   # the ship date: stamped when the item moves to 3. DONE
date_confidence: approx      # exact only when both dates were observed
stage:                       # optional sub-state inside the folder; written only by item-transition.mjs
---
```

**Status is not a field.** The containing folder is the status: `1. TODO`, `2. DOING`,
`3. DONE`, `4. ARCHIVED`. Changing status means moving the file, and the only thing that
moves it is `node scripts/pm/item-transition.mjs <ID> --to <status>`. Never `git mv` a story
by hand: the script also stamps the dates and appends the Status History row, and doing one
without the others is what makes a backlog drift.

**Item types.** `US-` stories, `BUG-` bugs and `TK-` tasks share the folders and the
frontmatter. The validator rejects an id whose prefix contradicts `type:`, and two files that
share an id. Take new ids from `node scripts/pm/next-id.mjs <type>`, which counts the ids of story
and plan files in every branch and the ids in branch names, so a number is never reused. Epics
are not items: they stay rows in `docs/project/epics.md`.

**Stage.** Inside a folder an item may carry a `stage`: `reviewed` and `planned` in TODO, and
`building` and `code-complete` in DOING. DONE and ARCHIVED take none. It is metadata about where
the item is in its lifecycle, not a status, so it never changes the folder or any dashboard
bucket. Only `item-transition.mjs` writes it, and the validator rejects a stage the folder does
not allow. Like status, it is never restated in the body.

**Status History.** The transition script appends a row to a `## Status History` table at the
end of the item for every change, and creates the section when it is missing. Do not write that
table by hand and do not copy it into other documents: it is the audit trail, it lives in git,
and Jira is deliberately not sent it.

## Never restate metadata in the story body

No `**Status:**` line, no `| Priority | Medium |` row, no epic restated in prose. The validator
rejects a row that repeats a frontmatter value, and for a concrete reason: a body that repeats
its status drifts from the folder, and then two places disagree about the same fact with nothing
to arbitrate. A row that only shares a field name, such as `| Type | Regression |` in a bug
report, says something frontmatter does not and is fine. Frontmatter is the only place metadata
is written.

## Derived, never authored

| Field | Derived from |
|---|---|
| `status` | the folder the file is in |
| `type` | the id prefix is checked against it; empty means `story` |
| `points` | `size` |
| `epic_no` | position in `docs/project/epics.md` |
| `depended_by` | the exact inverse of every `depends_on` |
| `ready` | every story in `depends_on` is Done |

`depends_on` is written on one side only, on purpose. Because `depended_by` is computed,
a dependency can never end up recorded on one side and missing on the other.

## The four folders, and the states that are not folders

Only four states have a folder and drive the dashboard: `1. TODO`, `2. DOING`, `3. DONE`,
`4. ARCHIVED`.

Intermediate states — planned, code complete, testing, blocked — are **not** folders. Do not
create directories for them and do not move the file for them. A story whose plan is approved is
still in `1. TODO`, and one under construction is in `2. DOING`; splitting either out would give
the dashboard a bucket whose meaning nobody agrees on. Where one of them is worth recording, it
is the `stage` field above, written by the transition script, so it can never disagree with the
folder. There is deliberately no "in review" stage: an item reaches DONE inside the pull request
that delivers it, so the review is a state of the pull request, not of the item on the base branch.

Blocked in particular is computed, not declared: a story is Blocked when something it
depends on is not Done. Writing "blocked" by hand would just be another fact that can go
stale.

## Lifecycle

The order, written once in `scripts/lib/lifecycle.mjs`:

1. TODO, then `reviewed`, then `planned` (a valid plan exists).
2. `--to doing` starts the build: the file moves, `stage: building`, `started` is stamped
   `exact`. A Blocked item is refused with exit 2 unless `--allow-blocked` is passed.
3. `--stage code-complete` when every acceptance criterion is ticked and covered.
4. `--to done` inside the pull request: the file moves, `completed` is stamped and the stage is
   cleared. Confidence is `exact` only when `started` is real and was itself exact, and `approx`
   otherwise.
5. Anything that will not be built → `4. ARCHIVED` with `--to archived --reason "<why>"`. The
   reason lands in the Status History. Never delete a story: the decision not to build something
   is worth keeping.

A step further than the next one is refused unless the call carries `--skip "<reason>"`, and the
reason is written to the Status History. A step back, or out of DONE or ARCHIVED, is refused
unless it carries `--reopen`, which keeps `started`, clears `completed` and records `approx`.
Neither flag is a way around the rules; each is a way to make an exception visible.

After any move, validate:

```bash
node scripts/pm/generate-dashboard.mjs && node scripts/pm/check-docs.mjs
```

Run `node scripts/pm/sync-all.mjs` to also sync the enabled integrations. Do that on the base
branch after the merge, not on the feature branch: Jira must not show Done before the change is
merged, and Confluence should not mirror unmerged documents. The `/story` skill drives a whole item
through review, plan, build, ship and close using the same script. `story-start` and `story-done`
are direct shortcuts held to the same rules.

## Dates and why the confidence flag matters

`started` is the first build, not the plan approval: the clock does not run while an item waits
in TODO. `completed` is the day the item was shipped, that is, closed inside its pull request, not
the day the pull request merged. So the cycle time the calibration measures is build to ship.

`exact` means both dates were stamped at their real transition. `approx` means one was backfilled
or reconstructed, or came from Jira moving ahead of the repository. Only `exact` items feed the
cycle-time calibration.

That distinction is what keeps the estimates honest. The roadmap projects delivery from
observed medians, so a handful of guessed dates would quietly turn a measurement into a
fiction that still looks like a measurement. When you do not know, use `approx`.

## Branches

`agent.autonomy` in `docket.config.json` decides who creates and pushes branches. The plan stage names the branch for the item so that plan conformance can find the plan (`feature/us-5-csv-export`, `fix/bug-12-login`, `chore/tk-4-deps`). With `autonomous` (the default), Claude creates it, pushes it at the ship stage and opens the pull request. With `ask`, creating it and pushing it are separate go-aheads. In both, Claude never merges, approves, force-pushes, deletes a branch or pushes to the base branch, and a branch listed in `branching.protected` receives no edits or commits from Claude.

## Plans

A plan lives at `docs/plans/<ID>_<slug>_plan.md` and exists so a reviewer can check the
finished work against something. Its frontmatter is `item`, `stacks`, `weight` and
`verification`. Its required sections are Scope, Uncovered commitments, Implementation (in
vertical `### Layer N` slices that each build, test and commit alone), Criteria map (one row per acceptance criterion: layer and proof), Do not run, and
Verification criteria. `node scripts/sdlc/check-plan.mjs` validates the shape, and the transition
script refuses `stage: planned` without a valid plan.

Every Scope row is `in scope` or `out of scope`, and an out-of-scope row always says why.
Anything the item promised that the plan does not build goes in Uncovered commitments with the
item that owns it; `unowned` is allowed but is reported as a warning, because a promise nobody
holds is a defect waiting to be found late. Plans are never deleted: they are the record of
what was agreed.

## Gates and reviewers

Gates are configured, never assumed. `gates.stacks` in `docket.config.json` names each stack,
its path globs and its test command, and nothing is enforced until a project declares one and
sets `gates.enforce`; the setup is in `docs/integrations/gates.md`. `node scripts/sdlc/gate.mjs`
records results keyed by a hash of the stack's current content, so any later edit turns an earlier
approval back into "not run". When the base branch cannot be found, an enforced gate fails
closed: not knowing what changed is never read as nothing having changed.
`code-reviewer` and `plan-conformance-reviewer` are read-only agents that end with a `VERDICT:`
line, and the orchestrating session, not the agent, records it. Never record a verdict the
reviewer did not give. Gate results are a cooperative record, not a tamper-proof one.

## Decisions

A decision that is expensive to reverse gets an ADR in `docs/decisions/`, copied from
`ADR-0000-template.md`. Numbers only go up and are never reused. An accepted record is never
edited to change what was decided; a new record supersedes it and both link to each other. Every
record has an Accepted debt section.

## Epic taxonomy is strict

A story whose `epic:` does not match a canonical name in `docs/project/epics.md` fails
generation with a non-zero exit. Fix the story's epic, or add the epic to `epics.md`
deliberately — never loosen the generator. The strictness is the mechanism that stops a
taxonomy from sprawling into near-duplicate names.

## Never hand-edit generated files

`docs/project/DASHBOARD.md`, `ROADMAP.md`, `dashboard.html`, `backlog.html`'s inline CSV,
and everything under `docs/project/metrics/` are generated. The validator re-derives the
date-independent ones in memory and byte-compares them, so a hand-edit is indistinguishable from
staleness and both are rejected. Fix the source and regenerate. Progress, the roadmap and the
estimates count stories only; bugs and tasks have their own dashboard section.
