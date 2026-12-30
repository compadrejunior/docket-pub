# ADR-0003: The agent creates, pushes and opens pull requests by default

| | |
|---|---|
| Status | Accepted |
| Decision owner | Project owner |
| Date | 2026-12-30 |
| Supersedes | The branch and push go-aheads of [ADR-0002](ADR-0002-lifecycle-revision.md); the rest of ADR-0002 stands |
| Related items | None |

## Context

Docket required an explicit yes for every branch and every push. In daily use those questions were almost always answered yes, and each one stopped the work until somebody came back to the session. The decisions that change the outcome are approving the plan and merging the pull request, and both remain.

## Decision

`agent.autonomy` in `docket.config.json` decides, and its default is `autonomous`: Claude creates the item branch, commits, pushes that branch and opens the pull request without asking. `ask` restores the earlier behaviour. In both levels Claude never merges or approves a pull request, force-pushes, deletes a branch, or pushes to the base branch or a protected one.

## Consequences

An item can go from an approved plan to an open pull request without interruption. The pull request becomes the first place a person is guaranteed to see the code. A project that upgrades without setting the value gets `autonomous`.

## Accepted debt

Nothing scans for secrets before a push, gates only warn by default, and `branching.protected` is empty by default, so under `autonomous` a secret can reach the remote before anyone has looked, and removing it afterwards does not make it safe again. The client's own permission prompts may still ask before `git push`; Docket does not widen the allow list. Reopen this if a secret or unwanted work reaches a remote this way, and until then a project that cannot accept the risk sets `ask`, turns on `gates.enforce` or uses its host's push protection.

## Follow-on documents

| Document | Why |
|---|---|
| [stories-and-plans.md](../../.claude/rules/stories-and-plans.md) | The branch rules |
| [SDLC.md](../project/SDLC.md) | The lifecycle in prose |
