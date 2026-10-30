# ADR-0001: Adopt an agentic SDLC that stays stack-agnostic

| | |
|---|---|
| Status | Accepted |
| Decision owner | Project owner |
| Date | 2026-10-30 |
| Supersedes | None |
| Partly superseded by | [ADR-0002](ADR-0002-lifecycle-revision.md), for the lifecycle details (where an item is closed, what `started` means, the stage vocabulary and how strictly the order is enforced). Everything else here stands. |
| Related items | None |

## Context

Docket began as a project-management layer: stories as Markdown, status as a folder, every view generated, and a validator that treats a hand-edit as staleness. It said nothing about how work gets done once a story is picked up, so each adopting team improvised the path from "started" to "done", and the improvisations drifted.

A mature sibling project had already solved that path for its own stack, with a plan per item, a stage inside the status folder, a single entry skill, hooks, independent reviewers and approvals keyed to content. Most of that machinery carries no knowledge of the stack it came from. Some of it does: its design checks, deploy verification and per-platform agents are bound to one product.

Docket is a template that other teams copy into repositories it knows nothing about, so anything that assumes a language, a cloud or a framework would break the first adopter who differs.

## Decision

Import the lifecycle mechanics and leave the stack-specific controls behind.

Imported: item types with checked id prefixes; an optional `stage` inside the DOING and TODO folders, written only by a transition script; plans with a machine-checked shape; one `/story` skill that routes by folder and stage; independent reviewer agents; content-hash gates; acceptance criteria paired with Gherkin scenarios; hooks; ADRs; a task-routing document; a live docs hub; a single sync command; and an opt-in dependency-security pack.

Not imported: the design-system checks, deploy verification, platform-specific implementer agents, and anything that names a language, framework or cloud.

Every control is driven by configuration the adopting project writes, and every control is inert until that configuration exists. Gates are off until a stack is declared and `enforce` is set. Protected branches are an empty list. The security pack is copied in only when the adopter asks.

Three Docket rules survive unchanged and shape how each piece was rewritten. There are still no dependencies, so scripts use only `node:*` builtins and hooks are Node rather than shell. Nothing creates a branch or pushes without the user's explicit go-ahead. Every integration warns and exits 0 rather than failing the local pipeline.

Atlassian access keeps one priority order everywhere: the Rovo connector, then the repo-declared Atlassian MCP Server, then the REST API. A script can run only the REST route, so a higher-priority route that could answer is handed off to the client skill rather than silently replaced by REST.

## Consequences

Adopters get a complete path from idea to merged change without choosing tools first, and the same path works whether the project is a web service or a documentation set.

The cost is more surface to maintain and one more thing to explain. Gates only help once a project describes its stacks, so the default experience is the lifecycle skill and the validators, with enforcement arriving later.

## Accepted debt

`stage` loosens the earlier rule that intermediate states never get a representation. It stays metadata and is written by one script, and the validator rejects a stage the folder does not allow, but it is a second place a status-like fact lives. Reopen this if the dashboard starts treating stage as a bucket of its own.

Gate state is cooperative: the file is local and unsigned, so it stops honest mistakes but not a determined bypass. Reopen if a team needs the gates as a hard control, in which case they belong in CI.

When a client-only route is first in the priority list, an unattended run cannot apply the sync and stops at a hand-off. Teams that need unattended syncs should run headless, which skips the client routes by design.

## Follow-on documents

| Document | Why |
|---|---|
| [stories-and-plans.md](../../.claude/rules/stories-and-plans.md) | The agent-facing rules that encode the stage and item-type contract |
| [SDLC.md](../project/SDLC.md) | The end-to-end lifecycle in prose |
