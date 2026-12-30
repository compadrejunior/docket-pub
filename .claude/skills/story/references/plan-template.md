---
item: US-000
stacks: [app]
weight: medium
verification: [unit]
---

# Plan: US-000 — Short, outcome-focused title

## Context

Why this change is being made and what prompted it, in two or three sentences. Link the item rather than restating its acceptance criteria.

## Scope

One row per stack declared in `docket.config.json` under `gates.stacks`, plus the three fixed rows. The verdict is exactly `in scope` or `out of scope`, and an out-of-scope row always says why. `stacks:` in the frontmatter must list exactly the stacks marked `in scope`.

| Area | Verdict | Notes |
|---|---|---|
| app | in scope | What changes in this stack |
| Docs | in scope | Which documents change |
| Tests | in scope | Which tests are written |
| Contracts | out of scope | No interface changes |

## Uncovered commitments

Anything this item promised or implied that this plan does not build. Each row names the item that owns it. Write `unowned` to flag a commitment nobody holds, which the validator reports as a warning. Write `None.` when there are none.

| Commitment | Owner |
|---|---|
| The mobile view of the export | US-000 |

## Criteria map

One row per acceptance criterion of the item, in order: AC1 is its first checkbox. `Proof` is `test` (a test tagged `[US-000 AC1]` will prove it), `manual` (someone checks it by hand) or `deferred <ID>` (another item owns it).

| AC | Layer | Proof |
|---|---|---|
| AC1 | 1 | test |
| AC2 | 2 | manual |

## Implementation

Vertical layers. Each one must build, pass its own tests and be committable on its own, so a reviewer can stop after any layer and still have a working tree.

### Layer 1 — name of the first slice

What it adds, which files it touches, and the tests that prove it.

### Layer 2 — name of the second slice

What it adds, which files it touches, and the tests that prove it.

## Do not run

Commands and actions that must not happen during this build, for example deploys, migrations against shared data or anything that publishes. Write "Nothing beyond the project defaults" when that is true.

## Verification criteria

The commands that prove the work, in the order to run them.

```bash
node --test "scripts/**/*.test.mjs"
node scripts/pm/generate-dashboard.mjs
node scripts/pm/check-docs.mjs
```
