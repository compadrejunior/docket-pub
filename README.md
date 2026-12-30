# Docket

A file-based, git-native project management system: stories live as Markdown files with
YAML frontmatter, status is which folder they're in, and every dashboard, roadmap and
backlog view is generated from that corpus — never hand-authored, never drifting.

Docket optionally keeps Jira, Confluence and your remote repository in step with that same
corpus, so the repository stays the single source of truth about the project rather than
one of several places that disagree.

It is a copy-and-adapt template, not a published package. Copy it into a project, run
`/docket-init`, and you're running.

## Philosophy

1. **Folder location is status.** A story's status is never a frontmatter field — it's
   which status folder the file lives in: `1. TODO`, `2. DOING`, `3. DONE`, `4. ARCHIVED`.
2. **Derive, never author.** Anything computable from the story corpus — dashboard,
   roadmap, backlog, points, dependency inverses, readiness — is generated. Enforced
   mechanically: the validator re-derives every generated artifact in memory and diffs it
   against disk, so a hand-edit and staleness are indistinguishable, and both are rejected.
3. **Self-calibrating estimates.** Delivery estimates start as defaults and switch to
   observed medians once enough completed stories carry trustworthy dates. Dates are tagged
   `exact` or `approx` so a guess can never pollute the calibration.
4. **One-directional dependencies.** Only `depends_on` is authored; `depended_by` and
   `ready` are computed, so a dependency can't be recorded on one side only.
5. **Epic taxonomy is strict, not suggestive.** A story whose `parent:` names no epic in `docs/epics/`
   hard-fails generation. The harshness is the point — it's what prevents taxonomy sprawl.
6. **Integrations are optional and never load-bearing.** Every integration that is
   disabled, unconfigured or unreachable warns and exits cleanly. The local core always
   works.

## Getting started

```bash
node scripts/pm/generate-dashboard.mjs   # regenerate every derived artifact
node scripts/pm/check-docs.mjs           # validate frontmatter and confirm nothing is stale
```

Both are plain Node ESM with no dependencies beyond `node:*` builtins — **no `npm install`,
no `package.json`, no build step.** That's the whole local core; everything below is
optional.

From Claude Code, run **`/docket-init`**. It detects your git remote, asks what you want
enabled, probes each connection route so you can see what actually works on your machine
before choosing, writes the configuration and runs the first generation.

### Adopting it into an existing repository

```bash
node scripts/template/adopt.mjs /path/to/your/repo --dry-run
node scripts/template/adopt.mjs /path/to/your/repo
```

Run it from a Docket checkout. It never overwrites your items, epics, plans or configuration: a file of yours that differs stays, with the new version beside it as `<name>.template-new`. Running it again from a newer checkout upgrades the files you have not edited, and `node scripts/doctor.mjs` lists what has drifted. Coming from 1.x, read [docs/UPGRADING.md](docs/UPGRADING.md).

### Adopting it manually

1. Copy this folder into your project.
2. Edit `docket.config.json`: set `product.name`, and the integrations you want.
3. Replace the seed files in `docs/epics/` with your own epics, one file each. Their status is computed from their stories.
4. Delete the four seed stories under `docs/stories/` and write your own. They are examples that
   ship with the template, not real items, so the rule against deleting a story does not apply to
   them; it applies from your first real item on. See
   [`docs/project/backlog.md`](docs/project/backlog.md) for the frontmatter schema.
5. Run the two commands above.

If you're onboarding story files that predate the convention, run
`node scripts/pm/add-frontmatter.mjs` first — it backfills missing keys without touching
keys that already exist.

## Layout

```
docket.config.json     # all configuration; tracked, holds no secrets
.mcp.json              # the repo-declared Atlassian MCP Server
.env                   # secrets; gitignored (.env.example is tracked)
docs/
  stories/
    1. TODO/           # authored story files (YAML frontmatter + Markdown body)
    2. DOING/
    3. DONE/
    4. ARCHIVED/
  plans/               # authored — one plan per item that changes code or content
  decisions/           # authored — architecture decision records
  epics/               # authored — one file per epic; status is computed
  LOCATIONS.md         # which documents to read first for a task (start here)
  index.html           # live docs hub (with browse.html and viewer.html)
  project/
    backlog.md         # authored — the authoring contract
    DASHBOARD.md       # generated
    ROADMAP.md         # generated
    dashboard.html     # generated
    backlog.html       # generated shell + generated inline CSV fallback
    story.html         # static viewer
    metrics/*.csv      # generated
    jira/state.json    # generated — Jira issue keys and content hashes
    confluence/state.json
scripts/
  lib/                 # config, env, ADF conversion, git remote, routes, HTTP client
  pm/                  # dashboard generator, validator, item transition, sync-all, Jira planner and executor
  sdlc/                # plan validator, gates, acceptance-criteria readiness
  security/            # dependency provider resolver and the custom scanner wrapper
  confluence/          # Confluence planner and executor
  jira/                # comment posting
  repo/                # pull request creation
  doctor.mjs           # route probe
  docs-serve.mjs       # local server for the docs hub
.claude/skills/        # story, story-start, story-done, docket-init, docket-doctor, pm-dashboard,
                       # jira-sync, confluence-sync, comment-issue, open-pr
.claude/agents/        # item-reviewer, code-reviewer, plan-conformance-reviewer (read-only)
.claude/hooks/         # story nudge, branch preflight, ship gate (Node, fail open)
```

## Integrations

All three are optional and independently configurable. In the code they default to off, so a
fresh copy with no `docket.config.json` talks to nothing. This repository's own
`docket.config.json` turns Jira and Confluence on for its maintainer's site, so run `/docket-init`
after copying: it rewrites the site, project key and space to yours before anything syncs.

| Integration | What it does | Setup guide |
|---|---|---|
| **Jira** | Creates and updates epics and items (stories, bugs and tasks, each as its own issue type), applies status transitions, syncs `depends_on` as Blocks links, sets priority, points, MVP and Ready | [docs/integrations/jira.md](docs/integrations/jira.md) |
| **Confluence** | Mirrors the `docs/` tree into a space as a page hierarchy | [docs/integrations/confluence.md](docs/integrations/confluence.md) |
| **Repository** | Opens pull requests on GitHub (via `gh`) or Bitbucket (via REST) | [docs/integrations/repository.md](docs/integrations/repository.md) |

### Three routes to Atlassian

There's no single right way to connect, so Docket offers three and lets you pick the order:

| Route | Setup | Trade-off |
|---|---|---|
| **Rovo connector** | none | Fastest if your client already has an authorized Atlassian connector. Tool names carry a per-user UUID, and each site needs its own grant. |
| **Atlassian MCP Server** | run one command, export one variable | An *alternative* to the connector, not an extra step — skip it if your connector works. Earns its keep headless, in CI, and for sharing one setup across a team. Also the only MCP route that reaches Bitbucket. |
| **Atlassian API** | token in `.env` | Works with no MCP client at all — CI, headless, a plain terminal. The guaranteed floor. |

`jira.routes`, `confluence.routes` and `repository.routes` in `docket.config.json` are
ordered preference lists, default `["connector", "mcp-token", "api"]`, which is the priority
Rovo connector, then MCP Server, then REST API. The first route that answers is used. A
single-element list pins one route, and its unavailability becomes a warning rather than a
silent switch. A script can only run the REST route, so when a higher route could answer,
`sync-all` hands the work to the sync skill instead of quietly using REST.

To see what works on your machine right now:

```bash
node scripts/doctor.mjs
```

It distinguishes an expired credential from an ungranted site from a variable that was set
in `.env` when it needed to be exported — three failures that otherwise look identical.

## Guardrails

By default Claude creates item branches, pushes them and opens pull requests without asking; set `agent.autonomy` to `ask` in `docket.config.json` to require your go-ahead each time. Merging is always yours.

Docket is stack-agnostic, so the checks that stop a bad push are configured, not assumed. You
declare your own stacks (their paths and test command), decide whether the gates bind or only
warn, and list any branches Claude must not edit. Nothing is enforced until you do. The fields,
what each one does, and what the hooks cannot see are in
[docs/integrations/gates.md](docs/integrations/gates.md).

## Commands

```bash
node scripts/pm/sync-all.mjs                  # regenerate, validate, then sync what is enabled
node scripts/pm/generate-dashboard.mjs        # regenerate every derived artifact
node scripts/pm/check-docs.mjs                # validate
node scripts/pm/item-transition.mjs US-003 --to doing   # the only writer of folder, stage and dates
node scripts/pm/next-id.mjs story             # next unused id, scanning other branches too
node scripts/pm/update-from-base.mjs          # merge the base branch and regenerate conflicting views
node scripts/sdlc/check-plan.mjs              # validate plans
node scripts/sdlc/item-readiness.mjs US-003   # acceptance criteria are well formed
node scripts/sdlc/gate.mjs status             # what is recorded for the current content
node scripts/docs-serve.mjs                   # serve the docs hub on 127.0.0.1:5757
node --test "scripts/**/*.test.mjs"           # run the script tests
node scripts/doctor.mjs                       # probe every integration route
node scripts/pm/jira-plan.mjs --json          # what would change in Jira (no network)
node scripts/pm/jira-apply.mjs --dry-run      # apply it, or preview with --dry-run
node scripts/confluence/confluence-plan.mjs   # what would change in Confluence
node scripts/confluence/confluence-apply.mjs  # apply it
```

## Using it from Claude Code

| Skill | Purpose |
|---|---|
| `/docket-init` | First-run setup: detect, probe, choose routes, configure, verify |
| `/docket-doctor` | Why isn't it connecting? |
| `/pm-dashboard` | Regenerate, validate, then sync whatever is enabled |
| `/story` | Drive one item through review, plan, build, ship and close from a single entry point |
| `/story-start`, `/story-done` | Shortcuts: move a story and stamp its dates, then regenerate and sync |
| `/jira-sync`, `/confluence-sync` | Push to Jira or Confluence directly |
| `/comment-issue` | Post a Markdown comment to a Jira issue |
| `/open-pr` | Open a pull request on GitHub or Bitbucket |

The chaining is the point: moving a story regenerates the artifacts, and regeneration ends
in a sync, so a "done" reported in chat is already reflected everywhere.
