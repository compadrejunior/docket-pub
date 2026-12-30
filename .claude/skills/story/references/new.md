# Stage: new

Create one or more items from free-text notes. The output is a file in `docs/stories/1. TODO/` with complete frontmatter, and a regenerated dashboard.

If the current branch is protected, stop and ask the user to switch to a working branch first: this stage writes files, and the hook would block them.

## Steps

1. Read the notes and split them into items. A bug report, a piece of chore work and a user-facing capability are three items, not one.
2. Infer the type of each from its language: something broken that used to work is a `bug`, something technical with no user-visible outcome is a `task`, anything else is a `story`. Never infer the epic. If the user did not name one, ask, because a wrong epic silently mis-rolls every dashboard number. If the epic they want has no file in `docs/epics/`, adding one is a deliberate act, so say so and confirm it rather than inventing a near-duplicate; then take its id from `node scripts/pm/next-id.mjs epic`.
3. Ask a single `AskUserQuestion` that confirms the types, lets the user drop any item they do not want, and collects the epic for each. This is the only question in this stage.
4. For each confirmed item, take the id from `node scripts/pm/next-id.mjs <type>`. It counts the ids of story and plan files in the working tree and in every branch, and the ids in branch names, so a number is never reused. Do not pick ids by looking at the folder.
5. Write the file from [story-template.md](story-template.md) as `docs/stories/1. TODO/<ID>_<snake_case_title>.md`. Set `type`, `epic`, `size`, `priority` and `depends_on` from what you know. Leave `started` and `completed` empty and `date_confidence: approx`, and do not write a `stage`, a status or a Status History: the transition script owns those. Write acceptance criteria concrete enough that someone else could say whether they were met; if you cannot, say so in the report instead of inventing precision.
6. Run `node scripts/pm/sync-all.mjs` so the new items appear everywhere.
7. Report the ids, titles, types and the epic each was filed under.

## Do not

Create a branch. Docket never does that unprompted, and the plan stage is where a branch is proposed. Do not add a `stage` field: the review stage is what sets `reviewed`.
