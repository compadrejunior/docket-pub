# Stage: ship

Deliver a code-complete item. The output is the item in `3. DONE` inside the pull request, a pushed branch and an open pull request, and only with the user's explicit go-ahead for each push.

An item reaches DONE here, in the branch, so the pull request carries its own closure and the base branch never needs a follow-up commit. Jira is not told it is Done until the merge.

## Steps

1. Re-read state. The item must be in `2. DOING` with `stage: code-complete`, and `node scripts/sdlc/gate.mjs verify` must pass. If it fails, go back to the build stage and say which requirement was unmet.
2. Show the user a short summary: the item, the layers committed, the gate results, each reviewer's verdict, and anything skipped or unverified. Be plain about what "done" rested on, including any criterion that was not verified and any reviewer comment left open.
3. Ask once, with `AskUserQuestion`, whether to push and open a pull request, and against which base branch (default: `repository.baseBranch` from `docket.config.json`, or the remote's default branch when that is unset). This is the final decision point of the lifecycle. A yes here covers this one push and this one pull request, and nothing else.
4. On approval, close the item inside the branch. Record the branch name in the note, because the close stage uses it to find the pull request after the merge:

   ```bash
   node scripts/pm/item-transition.mjs <ID> --to done --note "Shipped on branch <branch>"
   node scripts/pm/sync-all.mjs --no-jira --no-confluence
   ```

   `--no-jira` is deliberate: Jira would otherwise show Done before the change is merged. Confluence is held back for the same reason. Commit the item and the regenerated views as `docs(<id>): done`.

5. Push. This stage owns the push; `open-pr` never pushes. The ship-gate hook runs the gate check again before it:

   ```bash
   git push -u origin <branch>
   ```

6. Invoke the **open-pr** skill, which opens the pull request. It checks the gates itself first, because no hook can see the `gh` call it makes.
7. Report the pull request link, and tell the user the next step is theirs: review and merge, then run the close stage.

## Notes

Closing the item changes only documentation. If a stack's `paths` include `docs/**`, that change alters the stack's fingerprint and the recorded results go stale; keep documentation out of the stack paths, or rerun the unit gate and the reviewers after the move.

## Do not

Create a branch, force-push, merge or approve a pull request. If the user declines the push, leave the item at `code-complete`, do not move it to DONE, and stop.
