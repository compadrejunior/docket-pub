---
id: US-000
type: story
title: "Short, outcome-focused title"
epic: Replace with a canonical name from docs/project/epics.md
size: M
priority: medium
mvp: no
depends_on: []
started:
completed:
date_confidence: approx
---

# US-000 — Short, outcome-focused title

## User Story

> As a <role>, I want <capability>, so that <benefit>.

## Business Context

Why this matters now, in the vocabulary of the people who asked for it. Name the problem, not the implementation.

## Acceptance Criteria

One checkbox per criterion, each followed by exactly one Gherkin scenario. The checkbox is the claim, the scenario is how anyone can tell it was met, and `scripts/sdlc/item-readiness.mjs` fails when the two counts differ. Criteria are numbered by their order (AC1, AC2), and a test claims one by putting `[US-000 AC1]` in its name.

- [ ] The first observable behaviour

  ```gherkin
  Scenario: The first observable behaviour
    Given a precondition someone can set up
    When the user does one thing
    Then one result can be observed
  ```

- [ ] The second observable behaviour

  ```gherkin
  Scenario: The second observable behaviour
    Given ...
    When ...
    Then ...
  ```

## Non-Functional Requirements

Performance, accessibility, security or compliance constraints that apply to this item, each measurable. Write "None beyond the project defaults" when that is true.

## Implementation Notes

Constraints, prior art and traps a planner should know. This is guidance, not the plan. Leave decisions to the plan.

## References

Links to decisions in `docs/decisions/`, related items, and external documents.
