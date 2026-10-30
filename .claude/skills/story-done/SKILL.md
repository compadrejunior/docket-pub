---
name: story-done
description: Moves a story from 2. DOING to 3. DONE, stamping completed with today's date, as part of the pull request that delivers it. Also handles archiving a story that will never be built. Use when the user says a story is finished, asks to "close US-003", "mark this done", "archive that story", or invokes /story-done. It follows the same lifecycle rules as the story skill, so a story that is not code-complete needs a recorded --skip reason.
---

# story-done

Performs the DOING to DONE transition, and the archive transition for work that will not be built.

An item is closed inside the branch that delivers it, so the pull request carries its own closure and the base branch never needs a follow-up commit. Run this on the working branch, before the push, not after the merge. Jira learns the item is Done at the close stage, after the merge.

## Before moving anything

Confirm the story is actually finished, and say what "finished" rested on. If tests were run, report the result. If something in the acceptance criteria was not verified, say so and ask whether to proceed, because closing a story on an assumption is how a dashboard starts lying. When the project uses gates, `node scripts/sdlc/gate.mjs status` shows what is recorded for the current content.

## Procedure

1. **Close it.**

   ```bash
   node scripts/pm/item-transition.mjs <ID> --to done --note "Shipped on branch <branch>"
   ```

   - A story at `stage: code-complete` closes with no further flags. That stage already required every criterion to be ticked.
   - A story at any other position is refused, with a message saying which steps were skipped. If the user wants to close it anyway, ask, and pass the reason: `--skip "<reason>"`. It is written to the Status History.
   - A story that never had a start date has nothing to measure. The script then records `date_confidence: approx` and says so, so it never feeds the cycle-time calibration. If the user gives a date they are confident in, pass it with `--started <date>`, and the dates are recorded as exact. If it is a reconstruction, add `--approx`.

   The script moves the file with `git mv`, stamps `completed`, clears the stage, appends a Status History row, and regenerates the dashboard. Leave `started` alone.

2. **Validate, without touching Jira yet.**

   ```bash
   node scripts/pm/sync-all.mjs --no-jira --no-confluence
   ```

3. **Report** the story, the new status, what the dashboard now shows for overall progress, and that Jira will move after the merge.

## Archiving instead

A story that will never be built goes to `4. ARCHIVED` rather than being deleted, because the decision not to build something is itself worth keeping and a deleted file takes its reasoning with it.

```bash
node scripts/pm/item-transition.mjs <ID> --to archived --reason "Superseded by US-011"
```

The reason is required and is recorded in the Status History. "Superseded by US-011" is useful a year later; an empty archived story is not. The script never stamps `completed` on an archived story, because it was not completed. Archived stories are excluded from every percentage and points total but still appear in the backlog CSV, so they stay visible without distorting progress.

## Downstream effects worth mentioning

Completing a story can unblock others. After regenerating, check `ready` in `docs/project/metrics/backlog.csv` for stories that just became Ready and mention them, since that is usually the most useful thing anyone learns from closing a story.
