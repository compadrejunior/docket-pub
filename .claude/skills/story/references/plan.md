# Stage: plan

Turn a reviewed item into a plan a reviewer can check the finished work against. The output is `docs/plans/<ID>_<slug>_plan.md`, the item at `stage: planned` in `1. TODO`, and a branch named for the item.

The item stays in TODO. Planning is not building, and `started` records the first build, so the clock does not run while a plan is being written or waiting for its turn.

## Preconditions

The item is in `1. TODO` with `stage: reviewed`, and every item in its `depends_on` is Done. If a dependency is not Done, name it and ask whether to plan anyway; planning ahead is fine, and the dependency check is enforced again when the build starts. Never plan an item that has not been reviewed.

## Steps

1. Enter plan mode. Read the item, the code it will touch, the decisions it references and, when `gates.stacks` is configured, the stack names you must account for in the Scope table.
2. Write the plan from [plan-template.md](plan-template.md). Slice the work vertically into layers that each build, pass their own tests and commit on their own. A plan whose first layer cannot be committed alone is a plan to fix.
3. Fill the Scope table honestly. Every out-of-scope row needs a reason, and anything the item promised that the plan does not build goes in Uncovered commitments with the item that owns it. If nothing owns it, write `unowned`; do not hide it.
4. Present the plan with `ExitPlanMode`. The user's approval is the first decision point of this stage.
5. Settle the branch. The name carries the item id, so plan conformance can find the plan: `feature/<id>-<slug>` for a story, `fix/<id>-<slug>` for a bug, `chore/<id>-<slug>` for a task, with the id in lower case (for example `feature/us-5-csv-export`). Keep the current branch when its name already carries the item id. Otherwise, with `agent.autonomy: autonomous`, create it from the base branch with `git switch -c <name>`. When the item's epic sets `integration_branch`, that branch takes the base branch's place: create it from the base branch and push it if it does not exist yet (with `ask`, only on a yes), then branch the item from it and tell the user which commit it started from. If the current branch holds commits the base branch does not, ask which of the two to start from, because either answer changes what the pull request contains. With `ask`, use `AskUserQuestion` and offer: create it now, the user creates it, or stop. Create it only on a yes, and if the current branch is protected and the user declines a new one, stop: the next steps write files.
6. Save the plan to `docs/plans/<ID>_<slug>_plan.md` and run `node scripts/sdlc/check-plan.mjs <ID>`. Fix every error before continuing.
7. Record the stage and commit it. The script re-checks that a valid plan exists and refuses without one, and `--commit` commits the plan, the item and the regenerated views together, or changes nothing:

   ```bash
   node scripts/pm/item-transition.mjs <ID> --stage planned --commit
   node scripts/pm/check-docs.mjs
   ```

   Committing is allowed; pushing waits for the ship stage.
8. Report the plan path, the layer list and the branch. Stop. The build is the next stage and a separate approval.

## Do not

Start building, and do not move the item to DOING. Do not push. Do not write the plan file before the branch exists when the current branch is protected, because the hook blocks the write.
