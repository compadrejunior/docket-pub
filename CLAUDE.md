# Docket — agent contract

Docket is a file-based, git-native project management system. Stories live as Markdown
files with YAML frontmatter, a story's status is the folder it sits in, and every
dashboard, roadmap and backlog view is generated from that corpus. It is a
copy-and-adapt template, meant to be dropped into other repositories.

## Language

**Everything written in this repository is in English** — code, comments, commit messages,
documentation, plan files and chat about this repo. This holds regardless of the language
the user writes in. The template is meant to be adopted by other teams and read by other
agents, so one predictable language keeps it portable.

## Line breaks in prose

Never hard-wrap a sentence or paragraph at a fixed column. Write each paragraph and each
list item as one continuous line and let the editor or renderer soft-wrap it. A break
planted mid-sentence creates a visible seam that interrupts reading every time.

## The core loop

```bash
node scripts/pm/sync-all.mjs             # regenerate, validate, then sync the enabled integrations
```

That one command runs `generate-dashboard.mjs` (regenerate everything under `docs/project/`),
then `check-docs.mjs` (validate frontmatter and confirm nothing is stale), then each enabled
integration. Run it after any story move or frontmatter change, and before citing any number
from the dashboard. The two local steps can be run alone when you want the core without the
integrations. The `pm-dashboard` skill wraps it.

Work an item through its lifecycle with the `/story` skill: it reads the item's folder and
`stage`, runs the next step (new, review, plan, build, ship, close) and routes onward. The order
is fixed: an approved plan keeps the item in TODO with `stage: planned`, the first build moves it
to DOING and stamps `started`, and it reaches DONE inside the pull request that delivers it, so
closing never needs a commit on the base branch. A step that skips ahead needs `--skip "<reason>"`
and a step back needs `--reopen`, both recorded in the item's Status History. Read
[docs/LOCATIONS.md](docs/LOCATIONS.md) first for any task, because it says which documents to
load. When two sources disagree, precedence is: this file and the rules, then skills and agents,
then [docs/project/SDLC.md](docs/project/SDLC.md), then items and plans.

## Rules that are not negotiable

1. **Frontmatter is the only authored metadata.** Status is the folder. Never write a
   status line into a story body — the validator rejects it, because a body that restates
   its status drifts from the folder and then two places disagree with nothing to
   arbitrate.
2. **Never hand-edit generated files.** `docs/project/DASHBOARD.md`, `ROADMAP.md`,
   `dashboard.html`, `backlog.html`'s inline CSV and everything under
   `docs/project/metrics/` are derived. The validator re-derives them and byte-compares, so
   a hand-edit is indistinguishable from staleness and both fail. Fix the source.
3. **Never delete a story.** Move it to `4. ARCHIVED` with the reason recorded. The
   decision not to build something is worth keeping.
4. **`date_confidence: exact` means you observed it.** Only exact dates feed the
   cycle-time calibration. Use `approx` for anything reconstructed, so a guess cannot turn
   the roadmap's projections into a fiction that still looks like a measurement.
5. **Git actions follow `agent.autonomy`** in `docket.config.json`. With `autonomous` (the default), create the item branch, commit, push it and open its pull request without asking. With `ask`, each branch and each push needs the user's explicit go-ahead for that specific action. In both levels, never approve or merge a pull request, force-push, delete a branch, or push to the base branch or a protected one.
6. **An item's folder, `stage` and lifecycle dates are written only by
   `scripts/pm/item-transition.mjs`.** Never `git mv` a story or edit `started`, `completed` or
   `stage` by hand: the script also records the Status History row, and doing one of the three
   without the others is what makes a backlog drift. When Jira is ahead of the repository, the
   Jira sync moves the file through the same code, and an agent on an MCP route runs the same
   script with `--approx --skip "Jira is ahead of the repository"`.

Full detail lives in [.claude/rules/stories-and-plans.md](.claude/rules/stories-and-plans.md)
and [docs/project/backlog.md](docs/project/backlog.md).

## Integrations are optional, always

Jira, Confluence and the remote repository are each optional and independently
configurable in `docket.config.json`. The local core must keep working with all three off.

Any integration that is disabled, unconfigured, missing a credential or refused by the
server **warns and exits 0**. It never fails the local pipeline. Preserve that when
touching integration code — it is the property that makes the template safe to adopt
before anything is set up.

### Routes

Each integration carries an ordered `routes` list, default
`["connector", "mcp-token", "api"]`, walked in that priority until one answers: the Rovo
connector first, then the repo-declared MCP Server, then the REST API. Every Atlassian script,
skill and agent follows the same order, and none of them picks a route on its own:

- **connector** — the Atlassian connector in the user's client. Its MCP tool names carry a
  per-user connector UUID, so they must be resolved at runtime with `ToolSearch` and can
  never be hardcoded. **This route cannot run inside a subagent with a static tool
  allowlist.**
- **mcp-token** — the Rovo MCP Server declared in this repo's `.mcp.json`. Tool names are
  stable (`mcp__atlassian__*`), so this route is subagent-safe. Needs
  `ATLASSIAN_MCP_BASIC` exported in the launching shell; a value in `.env` is not read by
  `.mcp.json`.
- **api** — the REST calls in `scripts/`. The only route that works with no MCP client, so
  it is the floor for CI and headless runs.

`node scripts/doctor.mjs` reports which routes are live and why the others are not.

A script can run only the REST route. When a higher-priority route could answer, `sync-all.mjs`
shows the plan and hands off to the `jira-sync` or `confluence-sync` skill instead of silently
falling through to REST, which would override the order the user configured. With `--headless`
(or `CI` set) there is no client, so the client routes are skipped and REST applies the sync.

### Reconciliation direction

The repository wins on **content**. Jira wins on **status progress**. So a Jira transition
is never applied backwards: when Jira is ahead, the local story file moves instead,
stamped `approx`. Confluence is one-way, and pages are never deleted automatically.

## Layout

```
docket.config.json          # all project configuration; no secrets
.mcp.json                   # the repo-declared Atlassian MCP Server
.env                        # secrets, gitignored (.env.example is tracked)
docs/stories/{1. TODO,2. DOING,3. DONE,4. ARCHIVED}/   # authored
docs/plans/                 # one plan per item that changes code or content; authored
docs/decisions/             # architecture decision records; authored
docs/epics/                 # one file per epic; authored, status computed from its stories
docs/project/               # backlog.md authored; the rest generated
docs/LOCATIONS.md           # which documents to read first for a task
docs/index.html, browse.html, viewer.html   # live docs hub (node scripts/docs-serve.mjs)
docs/integrations/          # setup guides, the config schema, gates.md, the dependency-security pack
scripts/lib/                # config, env, frontmatter, item types, stages, ADF, remote, routes, HTTP
scripts/pm/                 # dashboard generator, validator, transition, sync-all, Jira planner and executor
scripts/sdlc/               # plan validator, gates, acceptance-criteria readiness
scripts/security/           # dependency provider resolver and the custom scanner wrapper
scripts/confluence/         # Confluence planner and executor
scripts/repo/               # pull request creation
scripts/template/           # adopt Docket into another repository, or upgrade it
scripts/doctor.mjs          # route probe
scripts/docs-serve.mjs      # local server for the docs hub
.claude/hooks/              # Node hooks: story nudge, branch preflight, ship gate (opt-in: dep-scan)
.claude/agents/             # item-reviewer, code-reviewer, plan-conformance-reviewer (read-only)
.claude/state/              # gate results keyed by content hash; gitignored
```

## Skills

`docket-init` sets the repo up. `docket-doctor` diagnoses connectivity. `pm-dashboard`
regenerates and syncs. `story` drives one item through its whole lifecycle; `story-start` and
`story-done` are shortcuts for the plain transitions. `jira-sync`, `confluence-sync`,
`comment-issue` and `open-pr` do what their names say.

## Guardrails are configured, never assumed

Docket is stack-agnostic. Gates (`gates` in `docket.config.json`), protected branches
(`branching.protected`) and dependency security (`security.dependencies`) are all inert until a
project describes its own stacks and opts in (see [docs/integrations/gates.md](docs/integrations/gates.md)),
and nothing in the template names a language, framework or cloud. The hooks fail open: tooling
trouble never blocks work, and only a real violation does. They read commands with a best-effort
parser, so they catch the usual ways of writing a push or a commit, not a script that does it
behind their back. Gate results are a cooperative record, not tamper-proof; if a team needs a hard
control it belongs in CI. With `gates.enforce` on, a base branch that cannot be found fails the gate
closed. Dependency security prefers GitHub Dependabot when it is available and
falls back to the custom check otherwise (see
[docs/integrations/dependency-security/README.md](docs/integrations/dependency-security/README.md)).

## Dependencies

There are none, and that is deliberate. Every script, hook and test is plain Node ESM using
only `node:*` builtins (tests use `node:test`), so `node scripts/...` works with no install
step. Run the tests with `node --test "scripts/**/*.test.mjs"`. Do not add a dependency or a
`package.json` without asking — the zero-install property is a large part of what makes this
template easy to adopt.
