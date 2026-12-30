---
name: jira-sync
description: >
  Pushes the local epic and story backlog (docs/project/epics.md + docs/stories/**/*.md)
  to the configured Jira project, creating missing issues, updating changed ones, applying
  status transitions, syncing depends_on as Blocks links, and setting priority, story
  points, the MVP flag and the computed Ready flag. Runs through whichever route is
  available — the Rovo connector, the repo-declared Atlassian MCP Server, or the REST API.
  Invoked by pm-dashboard after regeneration, or standalone when the user asks to "sync to
  Jira", "update Jira", or invokes /jira-sync.
---

# jira-sync

Keeps Jira aligned with the repository. **The repository is the source of truth for
content; Jira is the source of truth for status progress.** That asymmetry is the whole
reconciliation rule and is explained under "Never regress" below.

## Route selection

Route order and the connector/MCP/API caveats are in [CLAUDE.md](../../../CLAUDE.md) §
Routes; this skill's own tool names:

1. **connector** — resolve at runtime with `ToolSearch`:
   `select:createJiraIssue,editJiraIssue,transitionJiraIssue,createIssueLink,getTransitionsForJiraIssue,getJiraIssueTypeMetaWithFields,getAccessibleAtlassianResources`.
   Confirm the configured site appears in `getAccessibleAtlassianResources` — a site that
   was never granted fails in a way that looks like a permissions problem.
2. **mcp-token** — stable `mcp__atlassian__createJiraIssue` and so on.
3. **api** — hand off entirely to `node scripts/pm/jira-apply.mjs`. No MCP involved.

Run `node scripts/doctor.mjs` when unsure which routes are live.

If no route is available, report that and stop. Exit without error: a missing Jira
integration must never fail the local pipeline.

## Procedure

1. Regenerate first, so the plan reflects the current backlog:

   ```bash
   node scripts/pm/generate-dashboard.mjs && node scripts/pm/check-docs.mjs
   ```

2. Compute the plan. This never touches the network, so it is safe on any route:

   ```bash
   node scripts/pm/jira-plan.mjs --json
   ```

   If it reports `enabled: false` or a non-empty `missing`, report that and stop.
   If `bootstrapRequired` is true, do the bootstrap below first.

3. On the **api** route, that is the whole job — run `node scripts/pm/jira-apply.mjs` and
   report its summary line. The steps below describe what the MCP routes must do by hand.

4. Execute the plan in this order, which is not arbitrary: **epics before stories**,
   because a story's `parent` needs the epic key to exist; **creates before links**,
   because a link needs both endpoints; **fields before transitions**, so an issue is
   never briefly complete-but-empty.

   - `action: "create"` → `createJiraIssue`. Epics use the epic issue type. Every other
     item uses the issue type its `type` maps to in `jira.issueTypes` (by default `story`
     to Story, `bug` to Bug, `task` to Task), with `parent` set to the epic's key. Match the
     configured name against the project's real standard issue types, ignoring case. If the
     project has no such type, create the item as a Story, tell the user once, and carry on.
     Record `{ name, id }` under `types[<ID>]` in `state.json`: Jira does not change an
     issue's type through the edit API, so later updates must keep sending the type the
     issue was created as, and a local type change only earns a warning. Custom fields
     (points, MVP, Ready) go only to a type whose create screen shows them. Send the
     description with `contentFormat: "markdown"` where the tool supports it, after
     removing the `## Status History` section: that table is the audit trail, it lives in
     git, and sending it would change the description on every stage move.
   - `action: "update"` → `editJiraIssue` with only the fields that changed.
   - `action: "skip"` → do nothing. A no-change re-run must produce zero write calls.
   - `links.add` → `createIssueLink` of type `Blocks`. For a `depends_on` entry `D`, `D`
     is the **inward** issue (the blocker) and this story is the **outward** one.

5. After **every** successful mutation, write the issue key, content hash and last status
   into `docs/project/jira/state.json` immediately — never batch it to the end. A failure
   halfway through must not lose keys of issues already created, because the next run
   would create them a second time.

6. Report one summary line: created, updated, unchanged, transitioned, linked.

## Bootstrap (once per project)

1. Resolve the custom field ids **by name**, matching `jira.customFields` in
   `docket.config.json`, via `getJiraIssueTypeMetaWithFields`. Never hardcode a
   `customfield_NNNNN`: ids differ per site, so a hardcoded one silently writes to the
   wrong field somewhere else. If a name does not match, report exactly which one is
   missing rather than guessing.
2. Create the **first real story** from the plan — not a throwaway. This toolset has no
   delete, so a dummy issue is permanent.
3. Call `getTransitionsForJiraIssue` on it and step through the workflow until every
   reachable status is known. Record one transition per status **category** (`new`,
   `indeterminate`, `done`), not per name, since every project renames its steps. If no
   distinct fourth status exists for archived, collapse it onto done rather than inventing
   one.
4. Record all of it in `state.json` and continue the normal sync in the same run.

## Edited in Jira: do not overwrite

The repository wins on content that changed in the repository, not over an edit nobody has seen. After every create or update, store the issue's `updated` value in `state.json` under `updated[<KEY>]` and delete `remote[<KEY>]`, which only the REST route maintains. Before updating an issue, read its `updated`. When it differs from the stored value, read the summary, description and priority: if someone changed them in Jira, do not write that item, leave its content hash as it was, and tell the user what differs. Overwrite only when they say the repository wins. A change of status or a comment alone also moves `updated` and is not a conflict. Without a stored value, write as usual.

## Never regress

Before transitioning a story, read its current status category and compare ranks
(`new` < `indeterminate` < `done`).

- Jira behind the repo → apply the transition.
- Jira **ahead** of the repo → do **not** transition it back. Someone moved that card
  forward for a reason the repo has not heard about yet. Instead move the local story
  through the transition script, never by editing the file or running `git mv`:

  ```bash
  node scripts/pm/item-transition.mjs <ID> --to <doing|done> --approx --skip "Jira is ahead of the repository" --note "Moved by Jira sync"
  ```

  The date is `approx`, not exact, because the real transition happened on a date we do
  not know, and a guessed date in the cycle-time calibration would corrupt the estimates
  that calibration exists to keep honest. Using the script is what keeps a real `started`
  date, clears a stage the new folder does not allow, and records the move in the story's
  Status History. `jira-apply.mjs` makes the same move through the same code.

Epics are exempt: their status is derived from their stories, so there is no human
judgment to preserve and they may move in either direction.

## Known limitations — report these, do not work around them

- **No link deletion.** No MCP tool removes an issue link. Report a stale link and leave
  it in place rather than failing the run.
- **Reporter.** Many projects reject setting `reporter` explicitly, and Jira then
  attributes the connector's authenticated identity. That matches "whoever ran the
  command" only while those identities coincide. Compare `git config user.email` against
  the connected account and warn on divergence instead of silently attributing issues to
  the wrong person.
- **Fields the project does not expose.** A missing custom field is a warning, not a
  failure: sync everything else and say which field was skipped.

## What is never synced

`started`, `completed` and `date_confidence` stay in the repository. They feed the
cycle-time calibration, and Jira has no equivalent field whose semantics match.
