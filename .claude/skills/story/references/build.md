# Stage: build

Implement the approved plan one layer at a time and finish with the checks and reviews passing. The output is a commit per layer and the item at `stage: code-complete` in `2. DOING`.

The orchestrating session decides and commits. Delegate heavy, self-contained work to a subagent only when it saves real effort, announce each delegation in one sentence, and summarise what comes back before acting on it. Never let a subagent commit.

## Phase 0: find where the build stands

Do not trust memory. Read the item and its plan, run `git log --oneline` for the item's work and `node scripts/sdlc/gate.mjs status`, and resume at the first unmet step below.

Check the branch. Plan conformance finds the plan through the item id in the branch name, so a branch without it means that check is silently skipped. If the name lacks the id, or the branch is the base branch or a protected one, create the item branch as the plan stage describes when `agent.autonomy` is `autonomous`. With `ask`, stop and ask the user which branch to use, and do not create one without a yes.

Then, if the branch is behind the base branch, bring it up to date with `node scripts/pm/update-from-base.mjs`, which regenerates the generated views instead of leaving them to be resolved by hand. Then start the clock, before the first edit:

```bash
node scripts/pm/item-transition.mjs <ID> --to doing
```

This moves the item to DOING, sets `stage: building` and stamps `started` as the first code, so cycle time measures the build and not the wait. If the item is Blocked, the script exits 2 and names the dependencies that are not Done; ask the user, and add `--allow-blocked` only on a yes. If the item is already `building`, skip this.

An item that is in DOING with no stage was started with a shortcut or seeded, and may have no plan. Ask whether to plan first or continue without one. To continue, record it and carry on, and do not pretend a plan existed:

```bash
node scripts/pm/item-transition.mjs <ID> --stage building --note "Plan skipped: <reason>"
```

## Phase 1: implement, one layer at a time

For each layer in the plan, in order: write the code and its tests (name the criterion each test proves, `[<ID> AC<n>]`, as the plan's Criteria map lists them), run the stack's checks, and commit with `feat(<id>): layer <n> — <name>`. A layer that does not build and pass its own tests is not finished, so do not start the next one. Independent layers may run in parallel, but each is still committed on its own.

Committing is allowed. Pushing waits for the ship stage.

## Phase 2: unit gate

When `gates.stacks` is empty, there is nothing to run: skip this phase and Phase 3, and say in the report that no gates are configured, so nobody reads silence as a pass.

```bash
node scripts/sdlc/gate.mjs unit
```

It runs each touched stack's configured command and records the result against the current content hash. Fix failures and rerun. Do not report a pass that the gate did not record.

## Phase 3: review

Run the reviewers in a fresh context each, in this order, because each one needs what the previous one settled. First `code-reviewer`, once per touched stack and in parallel across stacks, after the unit gate passes. Then `plan-conformance-reviewer`, once for the branch, after the code reviews have no blocking findings, because it judges the final diff. Show the findings to the user as reported, never softened. Record each verdict the reviewer actually gave:

```bash
node scripts/sdlc/gate.mjs record-verdict --reviewer <name> --verdict <VERDICT>
```

Send only blocking findings back to be fixed, then rerun the unit gate and the affected reviewers. After three rounds without agreement, ask the user how to proceed. Never record a verdict the reviewer did not give.

## Phase 4: acceptance criteria

Tick each criterion in the item as the diff meets it, then:

```bash
node scripts/sdlc/item-readiness.mjs <ID> --complete
node scripts/sdlc/ac-trace.mjs <ID>
```

The second command shows which tagged test proves each criterion. It exits 1 while a criterion planned as `test` has none that passed, and says so when no stack declares `junit`.

The script checks structure and that nothing is left unticked. The judgement that each criterion is actually met by the diff belongs to `code-reviewer`; make sure its report addresses every criterion by name. A criterion that is not met blocks code-complete, however good the rest looks. This phase always runs, with or without gates: the transition to `code-complete` re-checks it.

## Phase 5: finish

```bash
node scripts/sdlc/gate.mjs verify
node scripts/pm/item-transition.mjs <ID> --stage code-complete --commit
node scripts/pm/check-docs.mjs
```

Report what was built, which gates passed, each reviewer's verdict and anything that was skipped or unverified. A phase may be skipped only when the configuration makes it empty or the user agreed, and the report then says so.
