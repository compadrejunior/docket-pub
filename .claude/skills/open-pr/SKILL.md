---
name: open-pr
description: >
  Opens a pull request on whichever provider hosts the repository — GitHub through the gh
  CLI, Bitbucket through its REST API using the same Atlassian credentials as the Jira
  sync — and falls back to printing the comparison URL when neither path is available. Use
  when the user asks to "open a PR", "create a pull request", "push this and open a PR",
  or invokes /open-pr.
---

# open-pr

Opens a pull request. The provider is detected from `origin`, so the same skill serves
GitHub and Bitbucket without the user having to say which one.

## Before anything happens

These are blocking, and none of them may be skipped for convenience:

1. **Confirm the source branch and the base branch with the user**, explicitly, even when
   both seem obvious. The base defaults to `repository.baseBranch` in
   `docket.config.json`, or to the remote's default branch when that is unset. When this
   skill is run from the `/story` ship stage, the user has already approved the push and
   the pull request there, so confirm only what is still unknown rather than asking twice.
2. **Never create a branch on your own.** If the work is sitting on the default branch,
   say so and ask what the branch should be called. Creating branches unprompted loses
   in-progress work.
3. **This skill never pushes.** The script says so too. The branch must already be on the
   remote, and pushing it is the caller's step, taken only with explicit authorization for
   that specific push. Approval for one push is not approval for the next one. If the
   branch is not pushed yet, stop and say so.
4. Confirm everything intended is committed.
5. **Never approve or merge a pull request into the main branch.** Opening one is the end
   of this skill's authority.

When `gates.enforce` is on, the script checks the gates itself before it opens anything and
stops if one is unmet. A hook cannot see the `gh` call it makes, so the check lives in the
script. A dry run is never gated.

## Routes

`repository.routes` is the user's preference order, and it applies only where the host
offers more than one way in. The host decides what exists:

- **GitHub** — the `gh` CLI, always. It is a command-line tool, not an Atlassian route,
  so the connector and MCP Server entries in `repository.routes` do not apply here and
  are skipped without comment.
- **Bitbucket** — walk `repository.routes` in order and take the first route that answers.
  The Atlassian MCP Server route can reach Bitbucket Cloud, but **only** under API-token
  authentication; the OAuth connector route exposes no Bitbucket tools at all, so a
  connector entry is skipped there. If an MCP route comes first and answers, open the
  pull request through that server's Bitbucket tool in this session. Only when the REST
  route is the first that answers should you run the script. It uses
  `ATLASSIAN_USER_NAME` and `ATLASSIAN_API_TOKEN` (or `BITBUCKET_ACCESS_TOKEN`), the same
  credentials the Jira sync uses, so Bitbucket adds no second secret. Do not run the
  script first just because it is convenient: that would override the order the user chose.

Run `node scripts/doctor.mjs` to see which routes are live on this machine.

## Opening it

Write the body to a file first, so multi-line Markdown survives the shell intact:

```bash
node scripts/repo/open-pr.mjs --title "<title>" --body-file <path> --base <base> --head <branch>
```

Add `--dry-run` to see what would be opened without opening it.

The script reports the pull request URL on success. When no route is usable it prints the
provider's comparison URL and exits 0 — that is a partial success, since the user can open
it in one click, and failing the run would help nobody. Report that URL rather than
treating it as an error.

## The body

Keep the title under about 70 characters. Structure the body as:

```markdown
## Summary
<one or two sentences: what changed and why>

## Changes
- <concrete change, in terms of behavior rather than files touched>

## Test plan
- <what was actually run or verified, with the result>
```

Write the test plan from what you genuinely ran. If something was not verified, say so
there rather than leaving the reader to assume it was.
