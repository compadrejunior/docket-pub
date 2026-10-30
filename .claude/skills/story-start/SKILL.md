---
name: story-start
description: Moves a story from 1. TODO to 2. DOING at the first build, stamping started with today's date. Use when the user says they are starting work on a story, asks to "start US-003", "move this to doing", "pick up the next story", or invokes /story-start. It follows the same lifecycle rules as the story skill, so a story that was not reviewed and planned needs a recorded --skip reason. For the full lifecycle (review, plan, build, ship) use the story skill instead.
---

# story-start

Performs the TODO to DOING transition, which means "the first code is being written". It is a file move, a frontmatter edit and a Status History row, and doing any one without the others is what makes a backlog drift, so all three go through one script.

## Procedure

1. **Resolve the story.** Find it under `docs/stories/1. TODO/<id>_*.md`. If it is already in `2. DOING`, say so and stop: the transition script keeps an existing start date, because it is real data and overwriting it corrupts the cycle-time calibration.

2. **Move it.**

   ```bash
   node scripts/pm/item-transition.mjs <ID> --to doing
   ```

   - A story that was reviewed and planned (`stage: planned`) moves with no further flags.
   - A story that skipped steps is refused, with a message saying how many. If the user really wants to start without a review or a plan, ask, and pass the reason: `--skip "<reason>"`. It is written to the Status History, so the shortcut is a recorded decision and not an accident.
   - A Blocked story makes the script exit 2 and name the dependencies that are not Done. Ask whether to start anyway, and add `--allow-blocked` only on a yes.

   On success the script moves the file with `git mv`, sets `stage: building`, stamps `started` and `date_confidence: exact`, appends the history row, and regenerates the dashboard.

3. **Validate.**

   ```bash
   node scripts/pm/generate-dashboard.mjs && node scripts/pm/check-docs.mjs
   ```

   Jira is synced later. An item reaches Jira as In Progress at its first sync after the build starts, and as Done only after its pull request merges.

4. **Report** the story id, its title, the new position, and any warning the script printed, such as a branch name that does not carry the item id.

## What not to do

Do not write a status line into the story body. The folder is the status, and the validator rejects a body that restates it.

Do not create a branch as part of this skill. Branching is the user's call; the plan stage proposes one.

Do not move the file or edit `started` by hand. The script is the only writer of those fields, which is what keeps the folder, the dates and the history in agreement.
