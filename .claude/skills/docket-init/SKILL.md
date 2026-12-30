---
name: docket-init
description: >
  Interactive first-run setup for Docket. Detects the git remote and provider, asks for
  the product name, asks which Atlassian integrations to enable, probes the three routes
  (Rovo connector / Atlassian MCP Server / Atlassian API) so the user can see what
  actually works on their machine before choosing, then writes docket.config.json, seeds
  .env, creates missing folders and runs the generator and validator. Use on a fresh
  copy of Docket, when adopting it into an existing repository, when the user asks to
  "set up Docket", "configure Jira sync", "connect Confluence", or invokes /docket-init.
---

# docket-init

First-run setup. The goal is that someone who just copied Docket into a repository ends
this conversation with a working local pipeline, and with each optional integration
either configured and verified or deliberately left off.

**Never invent credentials, create Jira custom fields, or create a Confluence space.**
Those are human actions. Report the exact specification and let the person perform it.

## 1. Read the ground truth first

Run these before asking anything, so the questions are informed rather than generic:

```bash
node scripts/doctor.mjs --json
```

That single call reports the detected git remote and provider, the current config, and a
per-route probe for every enabled integration. If `docket.config.json` does not exist yet
the defaults apply, which is fine — the probe still works.

Also check whether `.env` exists. If it does, never print its contents.

## 2. Product name and paths

Ask for the product name that should appear in generated headers. Default to the
repository's directory name rather than leaving it as `Docket`.

Only ask about `paths` if the repository already has a conflicting `docs/` layout. The
defaults (`docs/stories`, `docs/project`) are right for almost everyone.

## 3. Ask which integrations to enable

Ask about Jira, Confluence and the repository separately, because they are genuinely
independent — someone may want Jira and nothing else. State plainly that every one of
them is optional and that Docket's local core works with all three off.

For each one the user enables, collect only what that integration needs:

| Integration | Needs |
|---|---|
| Jira | site hostname (no scheme), project key |
| Confluence | site hostname (defaults to the Jira site), space key |
| Repository | base branch for pull requests (leave it unset to follow the remote's default branch, which is right for almost everyone); provider is auto-detected |

## 4. Show the routes and let the user choose

This is the step that makes the choice informed rather than guessed. Present the three
routes with their real trade-offs, alongside what the probe just reported:

- **Rovo connector** — nothing to configure, works immediately if their client already
  has an authorized Atlassian connector. Costs: MCP tool names carry a per-user connector
  UUID, so they cannot go in a static subagent allowlist, and each site needs its own
  grant.
- **Atlassian MCP Server** — declared in this repo's `.mcp.json`, authenticated by API
  token instead of a consent screen. Tool names are stable across machines and users, and
  there is no per-site grant. Needs an org admin to have enabled API-token auth, and it
  is the only MCP route that reaches Bitbucket.
- **Atlassian API** — the REST calls in these scripts. The only route that works with no
  MCP client at all, so it is the floor: CI, headless, a plain terminal.

Offer to try each route that the probe did not already rule out, and let the user pick
the order. The shipped default is connector, then MCP server, then API. Write the chosen
order into each integration's `routes` array.

If they pick a single route, say explicitly that this pins it: when that route is
unavailable the sync will warn and skip rather than quietly using another one.

## 5. Write the configuration

Write `docket.config.json` with the answers. Then, depending on the chosen routes:

- **Atlassian API route** — copy `.env.example` to `.env` if absent and tell the user
  which variables to fill. Never write a token value yourself, and never echo one.
- **Atlassian MCP Server route** — say up front that this is an *alternative* to the
  connector rather than an extra step, and that someone whose connector already works can
  skip it. It earns its keep for headless and CI runs, and for sharing one repo-declared
  setup across a team. If they want it, `.mcp.json` is already in the repo, so the only
  missing piece is one command that prints the exact line to run:

  ```bash
  node scripts/mcp-credential.mjs
  ```

  Then have them add that line to their shell profile and restart Claude Code. Do not
  hand them a `printf ... | base64` pipeline instead: it needs GNU coreutils and a POSIX
  shell, and elsewhere it silently produces a corrupted value that fails with a bare
  `401`. There is no `.env` variable for this, on purpose — `.mcp.json` expansion reads
  the launching environment and never reads `.env`, so a second copy in that file would
  only be a thing to get out of sync.
- **Rovo connector route** — nothing to write. If the probe could not confirm the site is
  granted, tell them to grant it in their client's connector settings.

## 6. Guardrails and dependency security (optional)

Everything in this step is off until the project opts in, so ask plainly and accept "not now". Do not enable anything the user did not choose.

Point the user at [docs/integrations/gates.md](../../../docs/integrations/gates.md), which documents every field below.

**Gates.** Ask which parts of the repository are separate stacks to check (for example a service, a client, a docs site), and for each one its path globs and the command that runs its tests. Write them under `gates.stacks` in `docket.config.json`. Then ask whether the gates should be binding: `gates.enforce: true` makes `git push` and `gh pr create` wait for a passing unit gate and an approving review, and `false` only warns. Recommend starting with `false`, so the team can watch the gates before they block anyone.

**Autonomy.** Ask whether Claude may create item branches, push them and open pull requests without asking (`agent.autonomy: autonomous`, the default) or must ask each time (`ask`). Say plainly that under `autonomous` work can reach the remote before anyone has looked at it, that nothing scans it for secrets on the way, and that merging stays with the user either way. Write the choice to `docket.config.json`.

**Protected branches.** Ask whether any branches must not receive direct edits or commits (usually the integration branch and the release branch), and write them under `branching.protected`. Say that this only prevents work on those branches; merging into them stays with the user.

**Dependency security.** Look for manifests and lockfiles (`package.json`, `requirements.txt`, `go.mod`, `Cargo.lock`, `pom.xml` and similar). If there are none, skip this part. If there are, explain the rule: prefer GitHub Dependabot when it is available, otherwise run the custom check. Run `node scripts/security/resolve-provider.mjs` and show what it would choose and why. Then offer to copy the pack from `docs/integrations/dependency-security/`: `dependency-security.yml` to `.github/workflows/`, `dependabot.yml` to `.github/dependabot.yml` with one block per ecosystem actually found, and `osv-scanner.toml` to the repository root. Write `security.dependencies.provider` only if the user wants to force `dependabot` or `custom`; `auto` is the default. Copy nothing without a yes.

## 7. Scaffold and verify

Create any missing folders (`docs/stories/{1. TODO,2. DOING,3. DONE,4. ARCHIVED}`,
`docs/project/metrics`), then run the local loop and report both summary lines:

```bash
node scripts/pm/generate-dashboard.mjs
node scripts/pm/check-docs.mjs
```

Finish with `node scripts/doctor.mjs` so the user sees the final route matrix.

## 8. Report the manual prerequisites

End by listing what only a person can do, and be specific about which ones actually apply
given the choices made:

- **Jira custom fields.** The sync writes story points, an MVP flag and a Ready flag. A
  Jira admin creates them once, matching the names in `docket.config.json`
  (`Story Points` as a Number field; `MVP` and `Ready` as single-choice Select lists with
  Yes/No options). The sync discovers them by name, so the names must match, but they do
  not need to be on any screen — screens gate the web UI, not the API.
- **API-token auth for MCP**, if the user chose that route: an organization admin has to
  enable it for the Rovo MCP Server before the token is accepted.
- **Confluence space**, if enabled: it must already exist, and the account must be able to
  create pages in it.

Do not block on any of these. Docket works without them; the affected sync warns and
skips until they are in place.
