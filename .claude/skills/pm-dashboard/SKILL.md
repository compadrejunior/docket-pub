---
name: pm-dashboard
description: >
  Regenerates every derived project artifact in docs/project/ — DASHBOARD.md, ROADMAP.md,
  dashboard.html, backlog.html and docs/project/metrics/*.csv — from the story backlog
  (docs/stories/**/*.md frontmatter) and docs/project/epics.md, validates the result, and
  then syncs whichever integrations are enabled. Use whenever a story moves between status
  folders (1. TODO / 2. DOING / 3. DONE / 4. ARCHIVED), when frontmatter changes (epic,
  size, priority, depends_on, started/completed dates), or when the user asks to "update
  the dashboard", "refresh the backlog", "regenerate the roadmap", or invokes
  /pm-dashboard directly.
---

# pm-dashboard

Regenerates every derived artifact under `docs/project/` from the one authored source of
truth: each story's YAML frontmatter under `docs/stories/{1. TODO,2. DOING,3. DONE,4.
ARCHIVED}/`, plus the canonical epic list in `docs/project/epics.md`.

**Never hand-edit** `DASHBOARD.md`, `ROADMAP.md`, `dashboard.html`, `backlog.html`'s inline
CSV, or anything under `docs/project/metrics/`. If a number looks wrong, fix the story
frontmatter or `epics.md` and regenerate. Patching the output does not survive the next
run, and the validator cannot tell a hand-edit from staleness anyway, so both are rejected.

The full authoring contract — the frontmatter schema, dependency rules, when to stamp
`started` and `completed` — lives in `docs/project/backlog.md`. This skill does not restate
it.

## Procedure

1. Run the one command that does the whole job:

   ```bash
   node scripts/pm/sync-all.mjs
   ```

   It regenerates, validates, then syncs each enabled integration in a fixed order. Only the
   first two steps can fail the run; every integration warns and exits 0 when it is disabled,
   unconfigured, unreachable or refused.

2. Report the generator and validator summary lines. If the validator fails, fix the flagged
   story file and run the command again. Do not hand-patch generated output to silence an
   error — that hides the real defect and the next regeneration reverts it.

3. Read what the sync step printed. It walks the route priority in `docket.config.json` (by
   default the Rovo connector, then the repo-declared Atlassian MCP Server, then the REST
   API) and applies the sync itself only when the route that answers is the REST API.

   When the first available route is the connector or the MCP Server, those run inside the
   agent client, so `sync-all` shows the plan and prints a line like
   `sync-all: jira needs the client route (connector): invoke the jira-sync skill`. Invoke
   that skill, which uses the same route. Do not fall through to the REST API yourself,
   because that would override the preference order the user configured.

   The connector route resolves MCP tool names carrying a per-user UUID, so it cannot run
   inside a subagent with a static tool allowlist. Run those syncs in the main session, or
   use the `mcp-token` or `api` route, both of which are subagent-safe. In CI or a plain
   terminal, pass `--headless` (or let `CI` be set) so the client routes are skipped and the
   REST route applies the sync.

Use `--no-jira` or `--no-confluence` to skip one integration, and `--dry-run` to plan without
applying.

That chaining is the point: a story move triggers regeneration, and regeneration ends in a
sync, so nothing needs a separate manual step. One deliberate exception: an item is closed
inside the pull request that delivers it, so while shipping the sync runs with `--no-jira
--no-confluence`, and Jira and Confluence catch up with `sync-all` after the merge. Jira must not
show Done before the change is merged.

## What the generator produces

- **`DASHBOARD.md`** — progress by count and by effort, a status pie, a burn-up chart once
  two or more snapshots exist, per-epic progress, Now/Next/Delivered, and the cycle-time
  table with the days-per-point estimation baseline.
- **`ROADMAP.md`** — the business-capability table, a projected forward plan, and a
  delivered timeline built from tracked dates.
- **`dashboard.html`** — a self-contained static snapshot.
- **`metrics/backlog.csv`** and the inline copy inside `backlog.html`. That inline copy is
  what lets the page work when opened straight off disk, since browsers block `fetch()` on
  `file://`.
- **`metrics/snapshots.csv`** — today's row upserted into the burn-up ledger.
- **`metrics/cycle-times.csv`** — median, mean, min and max days per size, plus the points
  baseline and the observed days-per-point ratio.

## Derived, never authored

Status comes from the folder. `points` come from `size`. `epic_no` comes from the order in
`epics.md`. `depended_by` is the exact inverse of every `depends_on`, so a dependency can
never be recorded on one side only. `ready` is computed: a story is Ready when every story
it depends on is Done, and Blocked otherwise.

A story whose `epic:` is not canonical aborts generation with a non-zero exit. Fix the
story, not the generator — that strictness is what stops the taxonomy from sprawling.

## Related

`scripts/pm/add-frontmatter.mjs` backfills missing frontmatter keys on story files that
predate the convention. It is an onboarding tool, not part of this loop.
