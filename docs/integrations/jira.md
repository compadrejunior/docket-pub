# Jira integration

Pushes epics and stories from this repository into a Jira project and keeps them aligned.
Optional: with `jira.enabled: false` nothing here runs, and the local dashboard pipeline is
unaffected.

## What gets synced

| Repository | Jira |
|---|---|
| `id` + `title` | issue summary |
| story body (frontmatter stripped) | description, converted to Atlassian Document Format |
| `priority` | issue priority (`unset` maps to Medium, Jira's own default) |
| `size` | story points, via S=1 M=3 L=5 XL=8 |
| `mvp` | the MVP select field |
| computed `ready` | the Ready select field |
| `epic` | the `parent` field, pointing at the epic issue |
| `depends_on` | `Blocks` issue links |
| the story's folder | a status transition |

Epic status is derived from its stories rather than authored: in progress when any story
is, done when all are, to do otherwise.

**Not synced:** `started`, `completed` and `date_confidence` stay in the repository. They
feed the cycle-time calibration and Jira has no field whose semantics match.

## Configuration

```json
"jira": {
  "enabled": true,
  "routes": ["connector", "mcp-token", "api"],
  "site": "your-company.atlassian.net",
  "projectKey": "DOC",
  "customFields": {
    "storyPoints": "Story Points",
    "mvp": "MVP",
    "ready": "Ready"
  }
}
```

`site` is the bare hostname, with no scheme and no path. `customFields` holds field
**names**, not ids — the sync resolves ids by name at runtime, because ids differ per site
and a hardcoded one silently writes to the wrong field somewhere else.

## The three routes

### Rovo connector

Nothing to configure. Works if your client already has an authorized Atlassian connector.

Two costs. MCP tool names carry a connector-instance UUID that differs per user and per
machine, so they must be resolved at runtime and **this route cannot run inside a subagent
with a static tool allowlist**. And authorization is granted per user *and per site*, so a
second site needs a second grant. A site that was never granted fails in a way that reads
like a permissions problem, which is the single most common cause of confusion here.

### Atlassian MCP Server

**You probably don't need this one.** It is an *alternative* to the connector, not an
extra step: if you already added Atlassian through your client's connector settings, that
route works and you can skip this section entirely. This route exists for two cases —
running headless or in CI where no client UI exists, and sharing one repo-declared setup
with teammates so tool names are identical for everyone.

It is Atlassian's same Rovo MCP Server, declared in this repository's `.mcp.json` and
authenticated with an API token rather than an interactive consent screen. Because the
server name comes from that file, tool names are stable (`mcp__atlassian__*`), which makes
this route subagent-safe and free of per-site grants.

Setup is one command, which prints the exact line to run:

```bash
node scripts/mcp-credential.mjs
```

Run the line it gives you, add it to your shell profile to keep it, restart Claude Code,
and check with `node scripts/doctor.mjs`.

Two things worth knowing about why it works this way. The credential is the base64 of
`email:token`, and it has to be an **exported shell variable** because `.mcp.json`
expansion reads the environment the client was launched with and never reads this
repository's `.env` — which is why there is no `.env` entry for it. And the helper builds
it in Node rather than telling you to run a `base64` pipeline, because that pipeline needs
GNU coreutils and a POSIX shell; elsewhere it produces a corrupted value that encodes
cleanly and then fails with a bare `401`.

An organization admin must have enabled API-token authentication for the Rovo MCP Server
before the token is accepted.

### Atlassian API

Four variables in `.env`:

```
ATLASSIAN_USER_NAME=you@example.com
ATLASSIAN_API_TOKEN=...
ATLASSIAN_JIRA_INSTANCE=your-company.atlassian.net
ATLASSIAN_JIRA_PROJECT_KEY=DOC
```

Create the token at `id.atlassian.com/manage-profile/security/api-tokens`.

**A routing detail worth knowing before you debug it.** Scoped API tokens are only honored
through `https://api.atlassian.com/ex/jira/{cloudId}/...`. Called against the site domain
directly, a scoped token doesn't fail loudly: it returns 200s with empty bodies and 404s on
resources that plainly exist, which reads as a permissions problem but is a routing one.
Docket always resolves the cloud id first and calls through the gateway, so this works for
classic and scoped tokens alike and no setting has to change based on which you have.

## One-time Jira admin setup

The sync writes three custom fields. A Jira admin creates them once:

| Field name | Type | Options |
|---|---|---|
| `Story Points` | Number | — |
| `MVP` | Select list (single choice) | Yes, No |
| `Ready` | Select list (single choice) | Yes, No |

Names must match `customFields` in `docket.config.json`, since discovery is by name. Option
labels are discovered dynamically and matched loosely, so a localized site using Sim/Não
works without configuration.

The fields do **not** need to be on a screen. Screens gate the web UI, not the API. A field
that is genuinely missing produces a warning and is skipped — the rest of the story still
syncs.

## Running it

```bash
node scripts/pm/jira-plan.mjs            # what would change — no network, no credentials
node scripts/pm/jira-plan.mjs --json     # the same as data
node scripts/pm/jira-apply.mjs --dry-run # walk the plan without writing
node scripts/pm/jira-apply.mjs           # apply it
node scripts/pm/jira-apply.mjs --force   # re-send descriptions even when unchanged
```

`--force` exists for one case: a change to the Markdown-to-ADF converter alters the
rendered output while leaving the source Markdown, and therefore the content fingerprint,
identical — so ordinary change detection would never notice.

From Claude Code, `/jira-sync` does the same through whichever route is available.

## Reconciliation, and why it is asymmetric

**The repository wins on content. Jira wins on status progress.**

Content — summary, description, priority, points, flags — always flows from the repository,
because the story file is the authored artifact.

Status is different. If Jira is ahead of the repository, someone moved that card forward
for a reason the repo hasn't heard about yet, so the transition is **not** applied
backwards. The local story file moves into the matching folder instead, through the same
transition code as `scripts/pm/item-transition.mjs`, with `date_confidence: approx` —
approx rather than exact because the real transition happened on a date nobody recorded,
and a guessed date in the cycle-time calibration would corrupt the very estimates the
calibration exists to keep honest. Because it uses that code, a real `started` date is
kept, a stage the new folder does not allow is cleared, and the move is recorded in the
story's Status History with the note "Moved by Jira sync". On an MCP route, make the same
move by running the script, never by editing the file:

```bash
node scripts/pm/item-transition.mjs <ID> --to <doing|done> --approx --skip "Jira is ahead of the repository" --note "Moved by Jira sync"
```

### Issue types

Each Docket item type becomes a Jira issue type, named in `jira.issueTypes`:

```json
"jira": { "issueTypes": { "story": "Story", "bug": "Bug", "task": "Task" } }
```

The names are matched against the project's standard issue types, ignoring case. A project
that has no Bug or Task type creates those items as Stories, with one warning per run, so
the sync still works. The type an issue was created as is kept in `state.json` under
`types`, because Jira does not change an issue's type through the API: a local type change
after creation only warns, and the issue keeps the type it has until someone changes it in
Jira. Each type's custom fields (points, MVP, Ready) are sent only if that type's create
screen shows them. The `stage` field is not synced, and neither is the Status History: that
audit trail lives in git, and sending it would change the description on every stage move.

Epics are exempt: their status is derived, so there's no human judgment to preserve.

## Idempotency

Every epic and story carries a content fingerprint in `docs/project/jira/state.json`. A
re-run with no repository changes must produce **zero** write calls. If it doesn't, change
detection is broken.

State is written after every single mutation, never batched to the end of the run: a
failure halfway through must not lose the keys of issues already created, because the next
attempt would create them a second time.

A missing or corrupt state file degrades to "re-send everything", which is the safe
direction.

## Known limitations

- **Stale links are not deleted.** No MCP tool removes an issue link, so a removed
  `depends_on` is reported and the link stays in Jira.
- **Reporter attribution.** Many projects reject setting `reporter` explicitly, and Jira
  then attributes whoever the connection is authenticated as. That matches "who ran the
  command" only while those identities coincide.
- **No reconcile mode.** If `state.json` is lost, recovery is to re-send everything, which
  can create duplicates if the issues still exist. Keep it in git.

## Edits made in Jira

The repository wins on content, but it does not silently erase an edit. After each write the sync keeps a fingerprint of the issue's summary, description and priority. When Jira no longer matches it and the item also changed here, the issue is left alone and reported until you copy the edit into the repository and run `node scripts/pm/jira-apply.mjs --force`, which makes the repository win everywhere. Issues synced before this existed gain their fingerprint at their next update.
