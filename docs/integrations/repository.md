# Repository integration

Opens pull requests on whichever provider hosts `origin`, and tells the rest of Docket how
to build links back into your source tree. Optional, and the only integration that is
partly useful with no configuration at all, since the provider is auto-detected.

## Configuration

```json
"repository": {
  "provider": "auto",
  "baseBranch": "",
  "routes": ["connector", "mcp-token", "api"]
}
```

`provider` is `auto` by default, resolved from the `origin` URL. Set it explicitly to
`github` or `bitbucket` only when the host name doesn't reveal it, such as a self-hosted
mirror.

`baseBranch` is the branch pull requests target, and the branch the gates compare your work
against. Leave it empty (the default) to follow the repository: it is then whatever `origin/HEAD`
points at, or else the first of `main`, `master` and `develop` that exists on the remote, or
`main`. Set it only when your pull requests target a different branch from the remote's default.

## GitHub

Uses the `gh` CLI, which handles authentication and the API surface. Install it and run:

```bash
gh auth login
```

The two Atlassian MCP routes are not merely unavailable on a GitHub remote, they are
**inapplicable** — GitHub is not an Atlassian product. `scripts/doctor.mjs` says exactly
that rather than reporting a misleading failure.

## Bitbucket

Bitbucket Cloud has an asymmetry worth knowing about:

- The **Rovo connector** route cannot reach it. The OAuth connector exposes no Bitbucket
  tools.
- The **Atlassian MCP Server** route *can* reach it, but only under API-token
  authentication — which is exactly how that route works anyway.
- The **API** route calls `POST /2.0/repositories/{workspace}/{repo}/pullrequests` with
  basic authentication built from `ATLASSIAN_USER_NAME` and `ATLASSIAN_API_TOKEN`.

Set `BITBUCKET_WORKSPACE` in `.env` only when the workspace differs from the owner segment
of the remote URL.

### Choosing a Bitbucket credential

Two work, and the choice is a real one rather than a formality.

| | Atlassian API token | Bitbucket access token |
|---|---|---|
| Header | `Basic base64(email:token)` | `Bearer <token>` |
| `.env` variable | reuses `ATLASSIAN_USER_NAME` + `ATLASSIAN_API_TOKEN` | `BITBUCKET_ACCESS_TOKEN` |
| Belongs to | a person | a repository or workspace |
| Reach | everything that person can see | exactly one repository, if you scope it that way |
| Survives that person leaving | no | yes |

Prefer the **Bitbucket access token** for anything shared or automated. It is bound to the
repository rather than to whoever created it, which is what you want for a credential that
sits in CI. Use the Atlassian token when you simply want one secret for everything and the
repository is your own. When both are present, the Bearer credential wins, because a
credential scoped to one repository is the safer thing to be holding.

**Whichever you pick, scopes are fixed at creation and cannot be added later.** Getting them
wrong means making a new token, not editing the old one.

#### Atlassian API token

Create it at `id.atlassian.com/manage-profile/security/api-tokens`, choosing **Create API
token with scopes**, and select the Bitbucket app alongside Jira and Confluence. The scopes
Docket needs are:

- `read:repository:bitbucket` — resolve the repository
- `write:pullrequest:bitbucket` — create the pull request

A token created without any Bitbucket scope fails with a message that names the problem
exactly, which is worth recognizing since it looks like a permissions issue on the
repository rather than a property of the token:

```json
{"type": "error", "error": {"message": "API Token provided has no Bitbucket scopes."}}
```

#### Bitbucket access token

Create it on the repository itself, under **Repository settings → Security → Access
tokens → Create Repository Access Token**, and grant:

- **Repository: Read** (`repository`)
- **Pull requests: Write** (`pullrequest:write`) — this is the one that actually creates
  pull requests

Copy it immediately. Bitbucket shows an access token exactly once and it cannot be viewed
again afterwards. Put it in `.env` as `BITBUCKET_ACCESS_TOKEN`.

A workspace access token works identically and covers every repository in the workspace,
which suits a team adopting Docket across several repositories.

Either way, `node scripts/doctor.mjs` makes a real API call rather than inferring success
from a non-empty variable, and reports which credential it used — so a scope mistake
surfaces there instead of at your first pull request.

The route preference walk handles the asymmetry on its own, so no special-casing is needed
in day-to-day use.

## Opening a pull request

```bash
node scripts/repo/open-pr.mjs --title "<title>" --body-file <path> --base <base> --head <branch>
```

`--base` defaults to `repository.baseBranch` (or the remote's default branch when that is
unset), `--head` to the current branch. Add `--dry-run` to see what would happen. Write the
body to a file rather than passing it inline, so multi-line Markdown survives the shell.

The script never pushes: the branch must already be on the remote. It does check the gates
before it opens anything, because the `gh` call it makes is invisible to any hook. With
`gates.enforce` on, an unmet gate stops it; with it off, the script only warns. A dry run is
never gated.

From Claude Code, `/open-pr`, which states the branches and, under `agent.autonomy: ask`, confirms them with you first.

### When no route works

The script prints the provider's comparison URL and exits **0**. That is a partial success,
not a failure: you can open the pull request in one click, and failing the run would help
nobody.

## What this integration will never do

- **Create a branch or push from the script.** `open-pr.mjs` does neither. Claude does both before calling it, without asking under `agent.autonomy: autonomous` (the default) and only with your go-ahead under `ask`. It never force-pushes, and never pushes to the base or a protected branch.
- **Approve or merge.** Opening a pull request is the end of this integration's authority.

## The other thing the remote is used for

Beyond pull requests, the remote determines how relative Markdown links are rewritten when
a story is published to Jira or Confluence. A link like `../3. DONE/US-001.md` means nothing
once the text lives in an issue, so it becomes an absolute URL — and the path segment is
provider-specific: GitHub uses `/blob/<ref>/`, Bitbucket uses `/src/<ref>/`. Getting it
wrong produces a link that 404s rather than one that visibly fails, which is why it is
detected from the host rather than assumed.

This works with no configuration at all. With no remote configured, relative links simply
degrade to plain text rather than becoming broken URLs.
