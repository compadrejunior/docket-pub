# Gates, branches, item types and security

Everything in this guide is configured in `docket.config.json` and is off until you configure it. Docket is stack-agnostic, so nothing here assumes a language, a test runner or a cloud: you describe your own, and Docket records and checks against that description. The full field list is in [docket.config.schema.json](docket.config.schema.json).

## Gates

A gate records that an expensive check (a test run, a review) passed for the exact content it ran against. Results are keyed by a hash of the files a stack owns, so any later edit turns every earlier result back into "not run", and nothing has to remember to invalidate anything.

```json
"gates": {
  "enforce": false,
  "stacks": [
    {
      "name": "app",
      "paths": ["src/**", "package.json"],
      "exclude": ["src/**/generated/**"],
      "unit": "npm test",
      "timeoutSeconds": 900,
      "coverageMin": 90,
      "lcov": "coverage/lcov.info",
      "lcovPrefix": "",
      "coverageExclude": ["src/vendor/**"]
    }
  ],
  "reviewers": ["code-reviewer", "plan-conformance-reviewer"]
}
```

A stack is a name and the files it owns. `paths` and `exclude` are globs: `**` crosses directories and `*` does not. Put build output, snapshots and generated code in `exclude` so a test run that rewrites them cannot invalidate its own result. Put anything the tests depend on, such as a lockfile or a config file, in `paths`. Keep documentation out of `paths`: moving an item to DONE edits a document, and that would change the fingerprint of a stack that owns it.

`unit` is the command that runs the stack's tests, run through your shell from the repository root. It has `timeoutSeconds` to finish (900 when unset); past that, the command and everything it started are killed and the gate records FAIL. The log under `.claude/state/gates/logs/` is written as the command runs, so a long run can be followed. With `coverageMin`, the gate also reads the lcov report at `lcov` and requires at least that line and branch coverage for each changed source file. A changed file the report does not mention fails, because the report cannot vouch for what it never saw. Paths are matched exactly; set `lcovPrefix` when the report is written relative to a sub-package. Files that are not source (documents, configuration, images), tests, deleted files, and anything in `coverageExclude` are not judged.

`junit` (a path, a glob or a list) names the JUnit XML reports the command writes. Right after the run, the gate reads the reports that run wrote and records which tests claim which acceptance criterion: a test claims one by naming it, `[US-003 AC2]`, in its name or class name. `node scripts/sdlc/ac-trace.mjs US-003` prints the table, and `verify` counts a criterion as unmet when its tests failed, were skipped or do not exist, unless the plan's Criteria map marks it `manual` or `deferred`. A run that writes no report fails. Without `junit` nothing is traced.

`reviewers` names the agents whose approving verdict is required. `code-reviewer` is judged once per touched stack. `plan-conformance-reviewer` is judged once per branch, and only when the branch name carries an item id and that item has a plan.

### Commands

```bash
node scripts/sdlc/gate.mjs scope             # branch, base, and which stacks the change touches
node scripts/sdlc/gate.mjs unit              # run each touched stack's command and record the result
node scripts/sdlc/gate.mjs record-verdict --reviewer code-reviewer --verdict APPROVE
node scripts/sdlc/gate.mjs status            # what is recorded for the current content
node scripts/sdlc/gate.mjs verify            # exit 2 when the change may not ship
```

### Enforcement

`gates.enforce` is `false` by default, so `verify` reports what is unmet and exits 0, and a project can watch the gates before they bind. With `true`, the ship-gate hook refuses `git push`, `gh pr create` and the open-pr script while a requirement is unmet, and the open-pr script checks the gates itself because no hook can see the `gh` call it makes.

The gate compares your work against the base branch: `repository.baseBranch`, or the remote's default branch when that is unset. If that branch cannot be found, then neither can the upstream, and an enforced gate **fails closed**. Not knowing what changed is never read as nothing having changed. Fetch the branch, or set `repository.baseBranch`. It also warns when you are on the base branch itself, where committed work is not compared against anything, and when the branch name carries no item id, because plan conformance then cannot be checked.

Gate results are a cooperative record, not a tamper-proof one. They stop an honest mistake, such as pushing before the checks ran on this content, not a determined bypass. A team that needs a hard control belongs in CI.

## Protected branches

```json
"branching": { "protected": ["main", "release/*"] }
```

Names or globs of branches on which Claude edits no repository file and records no commit (commit, merge, rebase, cherry-pick, revert or am). The list is empty by default, which blocks nothing. This only ever prevents work on a branch. Whether Claude creates and pushes item branches is set separately by `agent.autonomy` (`autonomous` by default, or `ask`); it never deletes one.

The hook reads shell commands with a best-effort parser. It understands separators, environment prefixes, `sudo` and similar wrappers, `bash -c`, `eval`, `$(...)` and path-qualified `git`. It cannot see a file written by a redirect or `sed -i`, a command assembled in a variable, or a script that runs git itself. It is a guard rail for honest mistakes, not a sandbox.

## Item types

```json
"items": { "types": { "story": { "prefix": "US" }, "bug": { "prefix": "BUG" }, "task": { "prefix": "TK" } } }
```

The id prefix must match the item's `type`, and the validator rejects a mismatch. You can rename a prefix or add a type, but the defaults are merged in, so one cannot be removed. Epics are not items; they are files in `docs/epics/` with no status folder.

## Jira issue types

```json
"jira": { "issueTypes": { "story": "Story", "bug": "Bug", "task": "Task" } }
```

The Jira issue type each item type is created as. A name the project does not have falls back to the story type with a warning. See [jira.md](jira.md#issue-types).

## Dependency security

```json
"security": { "dependencies": { "provider": "auto", "severity": "high" } }
```

`auto` prefers GitHub Dependabot when it is available and falls back to a custom `osv-scanner` check. See [dependency-security/README.md](dependency-security/README.md).
