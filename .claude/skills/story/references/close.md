# Stage: close

Finish an item whose pull request has merged, and recommend what to pick up next. The output is Jira and Confluence in step with the repository, and a recommendation. This stage edits no file and commits nothing.

The item is already in `3. DONE`: it travelled there inside its pull request. What remains is to confirm the merge and let the integrations catch up.

## Items of an epic with an integration branch

A merge into the integration branch delivers nothing to the base branch yet. Confirm the merge, do not run the sync, and say that Jira and Confluence follow when the epic's own pull request merges. Run the steps below once, after that merge.

## Steps

1. Find the pull request. The ship stage recorded the branch name in the item's Status History ("Shipped on branch ..."). With GitHub, ask `gh pr list --state merged --head <branch>`; on another provider use that provider's equivalent. If the pull request is still open, or was closed without merging, say so and stop. Syncing Jira to Done before the change lands records a Done that is not true.
2. Be honest about what "done" rested on. If an acceptance criterion was not verified, or a reviewer comment was left open, say so, and let the user decide whether that needs a follow-up item.
3. Make sure the base branch has the merge. If the current branch is not the base, tell the user to switch and pull, because they decide that. Then, on the base branch:

   ```bash
   node scripts/pm/sync-all.mjs
   ```

   It regenerates, validates, then syncs Jira and Confluence through the route priority in `docket.config.json`. If its output says an integration needs the client route, invoke the **jira-sync** or **confluence-sync** skill it names.

   The sync may rewrite `docs/project/jira/state.json`, which is derived state recording issue keys and hashes. Never commit it straight to the base branch. It rides along with the next change, and `sync-all` rewrites it only when something besides its timestamp changed.

4. Recommend the next item. Read `docs/project/metrics/backlog.csv` and rank the Ready items by priority, then by whether they unblock others (`depended_by`), then `mvp`. Name the top one with a one-line reason and the runner-up, and let the user choose.

## Archiving instead

Work that will never be built goes to `4. ARCHIVED` with the reason recorded, never deleted. That is a file move, so it happens on a working branch like any other change:

```bash
node scripts/pm/item-transition.mjs <ID> --to archived --reason "Superseded by US-009"
```

## Reopening

A defect found after an item was closed is a new `BUG-` item that names the original in its body. Reopening the original with `--reopen` is for correcting a record that was wrong, not for new work, because it discredits the dates the calibration relies on.
