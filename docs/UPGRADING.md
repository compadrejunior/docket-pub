# Upgrading from 1.x to 2.0

Version 2.0 has three changes that need a decision or a step from you. Commit your work first, and do the upgrade on its own branch.

## Steps

1. From a checkout of Docket 2.0, preview and then apply the upgrade to your repository:

   ```bash
   node scripts/template/adopt.mjs /path/to/your/repo --dry-run
   node scripts/template/adopt.mjs /path/to/your/repo
   ```

   Files you never edited are updated. A file you edited stays as it is, with the new version next to it as `<name>.template-new`: merge what you need and delete the copy. Updated scripts may expect the new version of a file you edited, so go through them before relying on the result.

2. Turn the epic table into epic files, then delete the table once you have moved anything else it holds:

   ```bash
   node scripts/pm/migrate-epics.mjs --dry-run
   node scripts/pm/migrate-epics.mjs
   ```

3. Regenerate, validate and sync: `node scripts/pm/sync-all.mjs`.

## What changes for you

- **The agent acts without asking.** With `agent.autonomy` unset, Claude creates item branches, pushes them and opens pull requests. Nothing scans for secrets before a push. Set `"agent": { "autonomy": "ask" }` in `docket.config.json` to keep being asked. See [ADR-0003](https://github.com/compadrejunior/docket-pub/blob/main/docs/decisions/ADR-0003-agent-autonomy.md).
- **Epics are files.** Stories use `parent: EP-001` instead of `epic:`, and an epic's status is computed. See [project/backlog.md](project/backlog.md#epics).
- **Plans need a Criteria map.** A plan of an item that is still open fails `check-plan` until it has one row per acceptance criterion, with `test`, `manual` or `deferred <ID>`.

Everything else is opt-in: `gates.stacks[].junit` for criterion traceability, `gates.stacks[].timeoutSeconds` (900 by default, so a slower test command needs a higher value), and `integration_branch` on an epic.
