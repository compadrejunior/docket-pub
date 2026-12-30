# ADR-0004: An epic is a file, and its status is computed

| | |
|---|---|
| Status | Accepted |
| Decision owner | Project owner |
| Date | 2026-12-30 |
| Supersedes | The epic table of [ADR-0001](ADR-0001-agentic-sdlc-stack-agnostic.md); the rest of ADR-0001 stands |
| Related items | None |

## Context

Epics were rows in one table with a hand-written status column. The column went stale because nothing connected it to the stories under it, and a table cell had no room for a description or for settings that belong to one epic.

## Decision

Each epic is a file in `docs/epics/` with an `EP-` id, and a story names it with `parent:`. The status is computed from the stories. An authored override needs a reason and is reported while it differs from the computed status. Epics get no status folders and no lifecycle: nothing about them moves, so there is no second writer of folders.

## Consequences

Upgrading is a breaking change: `node scripts/pm/migrate-epics.mjs` writes the files and rewrites each story's `epic:` line. Titles must be unique, because the views and the Jira state are keyed by title, which is also why existing Jira epic keys carry over.

## Accepted debt

An epic cannot be depended on or transitioned like a story. Reopen this if a team needs epic-level dependencies or a lifecycle of its own.

## Follow-on documents

| Document | Why |
|---|---|
| [backlog.md](../project/backlog.md) | The epic file format and the status rules |
