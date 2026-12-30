# Decisions

Architecture Decision Records for Docket and for the projects that adopt it. An ADR captures one decision that is expensive to reverse, the context that forced it, and what it costs. Reading the record later is how someone learns that a rule is deliberate rather than accidental.

## Conventions

A record is a file named `ADR-<four digit number>-<kebab-case-title>.md`, copied from [ADR-0000-template.md](ADR-0000-template.md). Numbers only go up and are never reused, even when a record is withdrawn, so a citation like "ADR-0007" always means one thing.

Statuses move in one direction: **Proposed**, then **Accepted**, then either **Superseded by ADR-NNNN** or **Deprecated**. A superseded record is kept and links forward to its replacement, and the replacement links back. Never edit an accepted record to change what was decided; write a new one that supersedes it.

Every record has an **Accepted debt** section, even when it only says "None". A decision that hides what it gives up cannot be revisited honestly.

Options still being compared belong in a topic folder as an options analysis. Write the ADR only when a choice is made, and cite the analysis from it.

Cite a decision by its id in stories and plans (`ADR-0003`), so the dashboard and the reviewers can follow the reference.

## Register

| ADR | Title | Status |
|---|---|---|
| [ADR-0001](ADR-0001-agentic-sdlc-stack-agnostic.md) | Adopt an agentic SDLC that stays stack-agnostic | Accepted |
| [ADR-0002](ADR-0002-lifecycle-revision.md) | Close items inside their pull request, and start the clock at the first build | Accepted |
| [ADR-0003](ADR-0003-agent-autonomy.md) | The agent creates, pushes and opens pull requests by default | Accepted |
| [ADR-0004](ADR-0004-epics-as-files.md) | An epic is a file, and its status is computed | Accepted |
