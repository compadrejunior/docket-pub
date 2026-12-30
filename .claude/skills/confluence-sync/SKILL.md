---
name: confluence-sync
description: >
  Mirrors the repository's docs/ tree into a Confluence space, reproducing the folder
  hierarchy as a page tree: folders become container pages, Markdown files become child
  pages, and a folder's README.md becomes that folder's own page content. Runs through
  whichever route is available — the Rovo connector, the repo-declared Atlassian MCP
  Server, or the REST API. Invoked by pm-dashboard after regeneration, or standalone when
  the user asks to "publish the docs", "sync Confluence", "update the wiki", or invokes
  /confluence-sync.
---

# confluence-sync

Publishes `docs/` to Confluence. **One-way: the repository is the source of truth and
Confluence receives the changes.** Nothing is ever read back into the repo.

## Route selection

Route order and the connector/MCP/API caveats are in [CLAUDE.md](../../../CLAUDE.md) §
Routes; this skill's own tool names:

1. **connector** — resolve at runtime with `ToolSearch`
   (`select:createConfluencePage,updateConfluencePage,getConfluencePage,getConfluenceSpaces`).
   Confirm the configured site is among the granted resources.
2. **mcp-token** — the server in this repo's `.mcp.json`, with stable
   `mcp__atlassian__*` names.
3. **api** — hand off to `node scripts/confluence/confluence-apply.mjs`.

Run `node scripts/doctor.mjs` when unsure. If no route is available, report it and stop
without error.

## Procedure

1. Compute the plan. No network, so it is safe on any route:

   ```bash
   node scripts/confluence/confluence-plan.mjs --json
   ```

   If it reports `enabled: false` or a non-empty `missing`, report that and stop.

2. On the **api** route that is the whole job — run
   `node scripts/confluence/confluence-apply.mjs` and report its summary.

3. On an MCP route, walk `nodes` **in the order given**. They are sorted parent-first
   because creating a child requires its parent's page id to already exist.

   - `action: "create"` → `createConfluencePage` with the parent's page id, the title,
     and the body.
   - `action: "update"` → read the page first to get its current version number, then
     compare it with the version in `state.json`. A different one means someone edited the page in Confluence: do not overwrite it, leave its state entry as it was, and tell the user; write only when they say the repository wins. Otherwise call `updateConfluencePage` with `version + 1`. Confluence optimistically locks on that
     number, so a cached value silently loses the write if a person edited the page in
     between.
   - `action: "skip"` → do nothing. A second run with no doc changes must create no new
     versions at all; if it does, change detection is broken.

4. Record each page id, version and content hash in
   `docs/project/confluence/state.json` after **every** mutation, not at the end.

## The mapping

| Repository | Confluence |
|---|---|
| a folder holding selected content | a container page |
| `some-doc.md` | a child page of its folder's page |
| a folder's `README.md` | the content of that folder's own page |
| a folder with nothing selected under it | no page at all |

The README rule exists because a folder page with a single "README" child underneath it
reads as a mistake to anyone browsing the space.

`confluence.include` and `confluence.exclude` in `docket.config.json` control what is
selected. The defaults publish every Markdown file under `docs/` and exclude the generated
metrics CSVs and the vendored assets, which are meaningless as wiki pages.

## Deletion is never automatic

Pages whose source file disappeared are reported as orphans and **left in place**.
Deletion is irreversible, and a space routinely holds pages authored directly in
Confluence that this repository has no business removing. Surface the list and let the
user decide. If they ask you to delete a specific page, confirm that exact page first.

## Titles

Confluence requires titles to be unique within a space, which a docs tree does not
guarantee — two folders can each hold a `backlog.md`. On a collision the title is
qualified with its parent path and retried once. Report when that happened so the user can
rename the source file if they would rather control the title themselves.

## Body format

Markdown is converted to Atlassian Document Format, so headings, tables, code blocks with
language, lists, blockquotes and links all survive. Relative links between repository files
are rewritten to absolute URLs on the hosting provider, since a relative path means nothing
once the text lives in a wiki. The source `.md` file is never modified by this conversion.
