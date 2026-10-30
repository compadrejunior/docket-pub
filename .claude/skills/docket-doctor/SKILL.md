---
name: docket-doctor
description: >
  Probes every Docket integration route (Rovo connector / Atlassian MCP Server /
  Atlassian API) and reports which are reachable, which are configured but failing, and
  why. Read-only — nothing is written to Jira or Confluence. Use before the first sync,
  whenever a sync warns and skips, when the user asks "why isn't Jira syncing", "check my
  Atlassian connection", "which route is Docket using", or invokes /docket-doctor.
---

# docket-doctor

Diagnoses integration connectivity. Its whole purpose is to separate failures that look
identical from the outside: an expired credential, a site that was never granted to the
connector, a variable set in `.env` that needed to be exported, and an integration that is
simply switched off all produce the same "sync skipped" message otherwise.

## Run it

```bash
node scripts/doctor.mjs
```

Add `--json` when you need the result as data rather than for a person to read.

## What the script can and cannot determine

The script settles the `api` route on its own, because it can make the call. It cannot
settle the two MCP routes by itself, since those live in the agent session rather than in
Node (route mechanics are in [CLAUDE.md](../../../CLAUDE.md) § Routes), so it reports what
configuration alone proves and marks the rest `?`.

Finish the check for any route the script marked `?`:

1. **Rovo connector** — resolve the Atlassian tools at runtime with `ToolSearch`
   (`select:getAccessibleAtlassianResources,getVisibleJiraProjects`). If they do not
   resolve, the connector is not connected. If they do, call
   `getAccessibleAtlassianResources` and check whether the configured site appears in the
   result. A site that is missing there is the single most common cause of a connector
   failure, and it presents as a permissions error rather than as a missing grant.
2. **Atlassian MCP Server** — the repo-declared server appears under stable names
   (`mcp__atlassian__*`). If those tools do not resolve, either `ATLASSIAN_MCP_BASIC` was
   not exported in the launching shell or the client has not picked up `.mcp.json` yet.

Report what you find per route, then state which route the sync would actually use.

## Reading the output

`✓` reachable, `?` only the session can confirm, `✗` unavailable. A `?` route is still
attempted at sync time — the walk takes the first route that answers, and only a route
that is provably unavailable is skipped.

The `→ would use:` line is the answer to "which route is Docket using". When it says no
route is available, the sync will warn and exit zero rather than fail, which is
deliberate: a missing integration must never break the local dashboard pipeline.

## Common findings and their fixes

| Finding | What it means |
|---|---|
| `needs ATLASSIAN_MCP_BASIC exported in your shell` | The value is in `.env`, which `.mcp.json` never reads. It must be exported in the shell that launches Claude Code. |
| `rejected the credentials (HTTP 401)` | The API token is wrong, expired, or belongs to a different account than `ATLASSIAN_USER_NAME`. |
| `rejected the credentials (HTTP 404)` on a project that exists | Usually the project key is wrong, or the account cannot see that project. |
| `could not reach <site>` | The site hostname is wrong. It must be the bare host, with no scheme and no path. |
| `not applicable — GitHub is not an Atlassian product` | Expected on a GitHub remote. The `gh` CLI is the route there. |
| `the OAuth connector exposes no Bitbucket tools` | Expected. Bitbucket is reachable through the MCP server under token auth, or through the REST API. |
