# Docket — Backlog

> **The backlog is generated. There is exactly one place to author story metadata: the story's own frontmatter.**
>
> | File | Nature | Rule |
> |------|--------|------|
> | `docs/stories/**/*.md` — **frontmatter** | **Authored — the single source of truth** | Edit this. The story's **folder** is its status. |
> | [`metrics/backlog.csv`](metrics/backlog.csv) | Generated | Never hand-edit. `node scripts/pm/generate-dashboard.mjs` |
> | [`backlog.html`](backlog.html) | Generated (renders the CSV) | Never hand-edit. Open it in a browser. |
> | [`DASHBOARD.md`](DASHBOARD.md) · [`ROADMAP.md`](ROADMAP.md) · [`dashboard.html`](dashboard.html) | Generated | Never hand-edit. |
>
> Validate everything with `node scripts/pm/check-docs.mjs` — it fails if any generated file is stale or
> hand-edited, if a dependency points at a story that doesn't exist, or if a story body re-declares metadata.
> That check covers both `metrics/backlog.csv` and the inline CSV embedded in `backlog.html`.

---

## Core philosophy

1. **Folder location is status.** A story's status is never a frontmatter field — it's which status folder
   the file lives in: `1. TODO`, `2. DOING`, `3. DONE`, `4. ARCHIVED`.
2. **Derive, never author.** Anything computable from the story corpus (dashboard, roadmap, backlog CSV/HTML,
   per-story points, dependency inverses) is generated, never hand-edited. The validator re-derives every
   generated artifact in memory and diffs against what's on disk, so a hand-edit and staleness are
   indistinguishable — and both get rejected.
3. **Self-calibrating estimates.** Delivery-time estimates start as defaults and progressively switch to
   observed medians once enough DONE stories carry trustworthy dates. Dates are tagged `exact` (real
   transition) vs `approx` (backfilled) so guesses can't pollute the calibration.
4. **One-directional dependencies.** Only `depends_on` is authored (a story lists what it needs first);
   `depended_by` is always computed as the inverse, never written by hand.
5. **Epic taxonomy is strict, not suggestive.** A story whose `parent:` names no epic in `docs/epics/`
   hard-fails generation. This is what prevents taxonomy sprawl.

---

## Epics

One file per epic, `docs/epics/EP-001_<slug>.md`, with `id`, `type: epic`, `title` (unique), `capability`, and the optional `status_override` with its required `status_reason`. Get the next id from `node scripts/pm/next-id.mjs epic`. An epic has no status folder: its status is computed from its stories, leaving out archived ones.

| Status | When |
|---|---|
| Shipped | every story is Done |
| In progress | a story is in DOING |
| Partial | some are Done, none is in DOING |
| Not built | none is Done or in DOING |
| No stories | it has none |

An epic may also set `integration_branch:` (one epic per branch). Its items branch from it and open their pull requests into it, the gates and `update-from-base` compare against it, and when every item is Done or Archived one pull request takes it to the base branch. Jira and Confluence are synced only after that last merge. Use it for work that must not ship half-finished; leave it unset otherwise.

An override replaces the computed status in every view, and the validator warns while the two differ. A project upgrading from the `epics.md` table runs `node scripts/pm/migrate-epics.mjs`.

## Sizing scale (T-shirt → points)

Stories are sized S/M/L/XL. Points feed effort-weighted completion % and the roadmap timeline.

| Size | Points | Rule of thumb |
|------|--------|---------------|
| **S** | 1 | Small, self-contained tweak (copy, color, single field, small fix) |
| **M** | 3 | A normal feature story (one screen/flow or one endpoint set) |
| **L** | 5 | Cross-cutting or multi-part feature (several screens + backend) |
| **XL** | 8 | Large initiative slice (new subsystem, deep cross-stack change) |

## Authoring a story

Everything the backlog and dashboard need lives in the YAML frontmatter:

```yaml
---
id: US-003                   # US- story, BUG- bug or TK- task; the prefix must match type
type: story                  # story | bug | task (empty means story)
title: "Add CSV export"
parent: EP-003               # the epic's id — see docs/epics/
size: S                      # S | M | L | XL  → points 1 | 3 | 5 | 8
priority: medium             # high | medium | low | unset
mvp: no                      # yes | no | (empty)
depends_on: [US-002]         # stories this one needs FIRST
started:                     # the first build: stamped when it moves to 2. DOING
completed:                   # stamped when it moves to 3. DONE
date_confidence: approx      # exact only when both dates were observed
stage:                       # optional; written only by scripts/pm/item-transition.mjs
---
```

**Status is the folder** — `1. TODO` · `2. DOING` · `3. DONE` · `4. ARCHIVED`. Never write a `Status` row in the
story body; the validator rejects it, because a body that restates its status inevitably drifts from the folder.

**Stage** is the optional sub-state inside a folder: `reviewed` and `planned` in TODO, and `building` and `code-complete` in DOING. It records where an item is in its lifecycle without adding a status, so it never changes a dashboard bucket. Only `item-transition.mjs` writes it, and the validator rejects a stage that the folder does not allow. There is no "in review" stage, because an item reaches DONE inside the pull request that delivers it.

**What the dates mean.** `started` is the first build, stamped when the item moves to DOING, so the clock does not run while an item waits in TODO to be reviewed or planned. `completed` is the day the item was shipped, closed inside its pull request, not the day that pull request merged. The cycle time the calibration uses is therefore build to ship. `date_confidence` is `exact` only when both dates were observed; a start date that was reconstructed, or a move that Jira made ahead of the repository, makes it `approx`.

**Type** is `story` (`US-`), `bug` (`BUG-`) or `task` (`TK-`). The validator rejects an id whose prefix contradicts the type. Get the next id from `node scripts/pm/next-id.mjs <type>`, which also looks at other branches so a number is never reused.

### Dependencies — you only ever write one direction

- **`depends_on`** — the stories this one needs first. This is the **only** dependency field you author, and the
  only one that can block: a pending story is **Blocked** while any story it depends on is not yet Done, and
  **Ready** when they all are.
- **`depended_by`** — the stories that need this one. **Computed** by the generator as the exact inverse of every
  `depends_on`. You never write it, so it can never be one-sided. A long `depended_by` list marks a bottleneck:
  shipping that story unblocks everything listed.

Likewise **`points`** (from `size`), **`epic`** and **`epic_no`** (from the `parent` epic), **`ready`** (every dependency is Done) and **`status`** (from the folder) are derived — they exist in the CSV but are never authored.

### Ready/Blocked

**`ready`** is computed for every story, uniformly and regardless of the story's own status: it is `Yes` when every story listed in `depends_on` is Done, and `No` otherwise. A story with no dependencies is therefore always Ready. This is never written by hand, because a hand-written "blocked" label is one more fact that can go stale the moment the blocking story closes.

The `ready` column in `metrics/backlog.csv` is also what the Jira sync pushes into the Ready field, so the same computation drives the local backlog and the tracker.

### Self-calibrating estimates

`metrics/cycle-times.csv` and the dashboard report a **days/point** figure per size. It starts at the flat assumption that one point is one day, and recalibrates to the ratio actually observed — median days divided by baseline points — once a size accumulates enough completed stories carrying `exact` dates. Use it to sanity-check the `size:` you assign to a new story against what that size has really cost on this project.

Only `exact` dates count. That is the whole reason the confidence flag exists: the roadmap projects delivery from these medians, so a few backfilled guesses would quietly turn a measurement into a fiction that still looks like a measurement.

---

## When a story's status changes

1. Run `node scripts/pm/item-transition.mjs <ID> --to doing|done|archived`. It moves the file between `docs/stories/1. TODO/` · `2. DOING/` · `3. DONE/` · `4. ARCHIVED/`, stamps the real date (`started:` on → DOING, `completed:` on → DONE), sets `date_confidence` to `exact` only when both dates are real, appends a row to the story's Status History, and regenerates the dashboard. Archiving needs `--reason`, which is recorded in that history. A step that skips ahead needs `--skip "<reason>"`, and a step back needs `--reopen`; both are recorded too.
2. Use `--stage <name>` to record progress inside a folder (for example `--stage planned`, or `--stage code-complete`) without moving the file. `planned` needs a valid plan in `docs/plans/`, and `code-complete` needs every acceptance criterion ticked.
3. Run `node scripts/pm/sync-all.mjs`. It regenerates, validates with `check-docs.mjs`, and then syncs whichever integrations are enabled, so Jira and Confluence reflect the move without a separate step.

The `story-start` and `story-done` skills perform all of that for you, and the `/story` skill drives the whole lifecycle. There is no separate backlog file to remember to update.

---

## Syncing to Jira

When `jira.enabled` is true in `docket.config.json`, the same frontmatter drives the tracker. Summary, description, priority, points, the MVP flag, the computed Ready flag, the epic parent link and `depends_on` as Blocks links all flow from the repository into Jira.

`started`, `completed` and `date_confidence` deliberately do **not** sync: they feed the cycle-time calibration and Jira has no field whose semantics match.

Reconciliation is asymmetric, and it is worth knowing which way each thing flows. **The repository wins on content**, because the story file is what someone authored. **Jira wins on status progress**, because a card moved forward in Jira records something real that the repository has not heard about yet — so the sync never drags a Jira status backwards. Instead it moves the local file into the matching folder and stamps the date as `approx`, since the real transition date was never recorded and a guess must not reach the calibration.

Full detail, including the one-time Jira admin setup, is in [../integrations/jira.md](../integrations/jira.md).

---

## Onboarding a new story file

If a story file predates the frontmatter convention (no `---` block, or missing keys), run
`node scripts/pm/add-frontmatter.mjs` first — it backfills missing keys with placeholders (`parent:` is left
empty since it can't be safely guessed) without touching keys that already exist. Fill in the placeholders
by hand, then run the generator and validator as above.

---

*The dashboard answers "how much is done"; the backlog answers "what's next and what's blocking it". Both derive
from the same stories, so they cannot disagree.*
