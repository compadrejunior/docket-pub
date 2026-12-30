# Stage: ship

Deliver a code-complete item. The output is the item in `3. DONE` inside the pull request, a pushed branch and an open pull request. Whether it asks first depends on `agent.autonomy`.

An item reaches DONE here, in the branch, so the pull request carries its own closure and the base branch never needs a follow-up commit. Jira is not told it is Done until the merge.

## Steps

1. Re-read state. The item must be in `2. DOING` with `stage: code-complete`, and `node scripts/sdlc/gate.mjs verify` must pass. If it fails, go back to the build stage and say which requirement was unmet.
2. Show the user a short summary: the item, the layers committed, the gate results, each reviewer's verdict, and anything skipped or unverified. Be plain about what "done" rested on, including any criterion that was not verified and any reviewer comment left open.
3. If the base branch moved, run `node scripts/pm/update-from-base.mjs` and rerun the gates. Settle the base branch: the epic's `integration_branch` when it has one, else `repository.baseBranch`, or the remote's default branch when that is unset. `node scripts/sdlc/gate.mjs scope` shows the one in force. Then read `agent.autonomy`. With `autonomous`, say which branch you are about to push and against which base, and carry on. Stop and ask instead when `gate.mjs verify` reported unmet requirements (they only warn while `gates.enforce` is off), when a criterion was not verified, or when the current branch is the base branch or a protected one. With `ask`, ask once, with `AskUserQuestion`, whether to push and open the pull request; a yes covers this one push and this one pull request, and nothing else.
4. Close the item inside the branch. Record the branch name in the note, because the close stage uses it to find the pull request after the merge:

   ```bash
   node scripts/pm/item-transition.mjs <ID> --to done --note "Shipped on branch <branch>" --commit
   node scripts/pm/sync-all.mjs --no-jira --no-confluence
   ```

   `--no-jira` is deliberate: Jira would otherwise show Done before the change is merged. Confluence is held back for the same reason.

5. Push. This stage owns the push; `open-pr` never pushes. The ship-gate hook runs the gate check again before it:

   ```bash
   git push -u origin <branch>
   ```

6. Invoke the **open-pr** skill, which opens the pull request. When `node scripts/sdlc/ac-trace.mjs <ID>` prints a table, put it in the body under `## Acceptance criteria`. It checks the gates itself first, because no hook can see the `gh` call it makes.
7. Report the pull request link, and tell the user the next step is theirs: review and merge, then run the close stage.

## Notes

When the epic has an integration branch and this was its last open item, say so. After the pull request merges, the epic reaches the base branch through one more: check out the integration branch, pull it, run `node scripts/pm/update-from-base.mjs` and the gates, push that merge and invoke **open-pr**, which refuses while an item of the epic is still open. Apart from creating the branch, merges of the base branch are the only thing pushed to it directly.

Closing the item changes only documentation. If a stack's `paths` include `docs/**`, that change alters the stack's fingerprint and the recorded results go stale; keep documentation out of the stack paths, or rerun the unit gate and the reviewers after the move.

## Do not

Force-push, merge or approve a pull request, or push to the base or a protected branch. Under `ask`, if the user declines the push, leave the item at `code-complete`, do not move it to DONE, and stop.
