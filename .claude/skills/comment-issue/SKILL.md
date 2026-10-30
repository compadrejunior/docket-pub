---
name: comment-issue
description: >
  Posts a Markdown comment to a Jira issue, resolving a local story id (US-003) to its
  Jira key through docs/project/jira/state.json. Use when the user asks to "comment on
  the issue", "post the spike result to Jira", "add a note to DOC-12", or invokes
  /comment-issue. Always shows the draft and gets explicit approval before posting.
---

# comment-issue

Posts a comment to a Jira issue. This is deliberately not part of `jira-sync`: the sync is
idempotent and derives everything from the repository, whereas a comment is a one-off
statement that must never be re-sent on the next run.

## The rule that matters

**Always show the drafted comment to the user and get explicit approval before posting.**
A comment is visible to everyone on the project and cannot be un-sent. Draft it, show it,
wait for a clear yes. Never post as a side effect of some other task.

## Procedure

1. Resolve the target. A Jira key (`DOC-12`) is used directly. A story id (`US-003`) is
   looked up in `docs/project/jira/state.json` under `stories`. If it is not there, the
   story has not been synced yet — say so rather than guessing a key.
2. Draft the comment to a scratch file. Markdown is converted to Atlassian Document
   Format, so headings, tables, code blocks, lists and links all survive; relative repo
   links are rewritten to absolute URLs on the hosting provider.
3. Show the draft to the user. Get approval.
4. Post it:

   ```bash
   node scripts/jira/post-comment.mjs <ISSUE-KEY|STORY-ID> <path-to-markdown>
   ```

   Add `--dry-run` first to inspect the converted document without posting.

5. Report the comment id and the direct link the script prints.

## Routes

Follow the route order in `jira.routes` of `docket.config.json`, which by default is the
Rovo connector, then the repo-declared Atlassian MCP Server, then the REST API. The order
is the user's preference, so do not reorder it and do not reach for the script first.

1. **connector** — post through the connector's add-comment tool, resolving the tool
   name at runtime with `ToolSearch`, because it carries a per-user connector id.
2. **mcp-token** — post through the same tool on the `mcp__atlassian__` server declared in
   `.mcp.json`, whose tool names are stable.
3. **api** — `node scripts/jira/post-comment.mjs`, which needs `ATLASSIAN_USER_NAME` and
   `ATLASSIAN_API_TOKEN` in `.env`. This is the floor when no MCP client exists, such as a
   plain terminal or CI.

Take the first route that answers, and say which one you used. Either way the approval
step above still applies.

Unlike the sync, a missing prerequisite here is a real error rather than a warning: the
user explicitly asked for this comment, so silently skipping it would be worse than
failing loudly.

## Writing the comment

Match the register of the issue. A spike result wants a short context paragraph, a table
of what was checked against what was found, and a closing sentence stating the outcome.
Keep process bookkeeping out of it — time spent, ticket hygiene and workflow notes belong
in the tracker's own fields, not in prose someone has to read past.
