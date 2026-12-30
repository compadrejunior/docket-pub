# Locations

Where to find things, and what to read first for a given job. Agents should load the documents a task needs from here rather than scanning the tree, and people adopting Docket can use it as a map.

## Task to source

| If the task is | Read first | Then |
|---|---|---|
| Understand how work flows | [project/SDLC.md](project/SDLC.md) | [../.claude/skills/story/SKILL.md](../.claude/skills/story/SKILL.md) |
| Write or edit a story | [../.claude/skills/story/references/story-template.md](../.claude/skills/story/references/story-template.md) | [project/backlog.md](project/backlog.md) for the frontmatter contract |
| Upgrade or adopt Docket | [UPGRADING.md](UPGRADING.md) | `scripts/template/adopt.mjs` |
| Choose an epic | [epics/](epics/) | The strictness rule in [../.claude/rules/stories-and-plans.md](../.claude/rules/stories-and-plans.md) |
| Plan a story | [../.claude/skills/story/references/plan-template.md](../.claude/skills/story/references/plan-template.md) | [../.claude/skills/story/references/plan.md](../.claude/skills/story/references/plan.md) |
| Review code against a plan | [../.claude/agents/code-reviewer.md](../.claude/agents/code-reviewer.md) | [../.claude/agents/plan-conformance-reviewer.md](../.claude/agents/plan-conformance-reviewer.md) |
| Record a decision | [decisions/README.md](decisions/README.md) | [decisions/ADR-0000-template.md](decisions/ADR-0000-template.md) |
| See project status | [project/DASHBOARD.md](project/DASHBOARD.md) | [project/ROADMAP.md](project/ROADMAP.md) |
| Fix a sync that is not working | [integrations/](integrations/) | `node scripts/doctor.mjs` |
| Set up gates, protected branches or item types | [integrations/gates.md](integrations/gates.md) | `gates` in [../docket.config.json](../docket.config.json), then `node scripts/sdlc/gate.mjs status` |
| Move an item, or see why a move was refused | [../.claude/rules/stories-and-plans.md](../.claude/rules/stories-and-plans.md) | `node scripts/pm/item-transition.mjs` (its header lists every flag) |
| Add dependency security | [integrations/dependency-security/README.md](integrations/dependency-security/README.md) | The `security` block in the config |

## What lives where

| Path | What it is | Authored or generated |
|---|---|---|
| `docs/stories/1. TODO` to `4. ARCHIVED` | One Markdown file per work item; the folder is the status | Authored |
| `docs/plans/` | One plan per item that changes code or content | Authored |
| `docs/decisions/` | Architecture decision records | Authored |
| `docs/epics/`, `docs/project/backlog.md` | The epics and the authoring contract | Authored |
| `docs/project/DASHBOARD.md`, `ROADMAP.md`, `*.html`, `metrics/` | Views derived from the stories | Generated, never edited |
| `docs/project/jira/`, `confluence/` | Sync state for the integrations | Generated |
| `docs/index.html`, `browse.html`, `viewer.html`, `assets/` | The live docs hub | Authored |
| `docs/integrations/` | Setup guides and the config schema | Authored |
| `scripts/pm/` | Generator, validator, transition, sync | Code |
| `scripts/sdlc/` | Plan validator, gates, readiness check | Code |
| `scripts/lib/` | Shared modules: config, frontmatter, routes, item types, stages | Code |
| `.claude/skills`, `agents`, `hooks`, `rules` | How Claude Code works in this repository | Authored |
| `.claude/state/` | Local gate results, keyed by content hash | Generated, gitignored |

## Reading playbooks

**Starting a story.** Read the story, its epic in `docs/epics/`, and every story it depends on. Run `node scripts/pm/sync-all.mjs` first so you are looking at current numbers.

**Planning.** Read the story's acceptance criteria and any decision it cites, then the stack names under `gates.stacks` so the Scope table is complete.

**Reviewing.** Read the plan before the diff. A reviewer who reads the diff first tends to approve what is there and miss what is absent.

**Adopting Docket.** Run the `docket-init` skill. Then declare your stacks under `gates`, decide whether `enforce` should be on, and list protected branches under `branching`.
