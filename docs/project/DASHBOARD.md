# Docket — Project Dashboard

> **Generated 2026-10-30** from the story backlog. Do not edit by hand — run `/pm-dashboard` (or `node scripts/pm/generate-dashboard.mjs`) to refresh. Business/functional view only.

## Overall progress

- **By story count:** 1 of 3 done — **33%**  `███████░░░░░░░░░░░░░`
- **By effort (size points):** 3 of 9 pts — **33%**  `███████░░░░░░░░░░░░░`
- **In progress:** 1 · **Backlog:** 1 · **Archived:** 1 (excluded from totals)

```mermaid
pie showData
    title Story status
    "Done" : 1
    "In progress" : 1
    "Backlog" : 1
```

## Burn-up

```mermaid
xychart-beta
    title "Stories completed over time"
    x-axis [07-19, 08-10, 08-11, 10-30]
    y-axis "Stories" 0 --> 3
    line [1, 1, 1, 1]
    line [3, 3, 3, 3]
```

## Progress by epic

| Epic | Capability status | Done | Doing | Todo | % (effort) | |
|------|-------------------|-----:|------:|-----:|-----------:|--|
| Onboarding | 🔧 In progress | 1 | 0 | 0 | 100% | `████████████` |
| Core Workflow | 🔧 In progress | 0 | 1 | 0 | 0% | `░░░░░░░░░░░░` |
| Reporting | ❌ Not built | 0 | 0 | 1 | 0% | `░░░░░░░░░░░░` |

## Bugs and tasks

_No bugs or tasks yet. Progress above counts stories only; bugs and tasks appear here, so a run of small fixes cannot make delivery look faster than it is._

## Now — in progress

- **Build primary dashboard view** — _Core Workflow_ · L

## Next — top of backlog

- Add CSV export — _Reporting_ · S · priority: medium

## Delivered — 1 stories

See [ROADMAP.md](ROADMAP.md) for the timeline and [How long stories actually take](#how-long-stories-actually-take).

## How long stories actually take

| Size | Points (baseline) | Samples | Median days | Mean | Min | Max | Days/point | Basis |
|------|------------------:|--------:|------------:|-----:|----:|----:|-----------:|-------|
| S | 1 | 0 | — | — | — | — | 1 | default |
| M | 3 | 1 | 4 | 4 | 4 | 4 | 1 | default |
| L | 5 | 0 | — | — | — | — | 1 | default |
| XL | 8 | 0 | — | — | — | — | 1 | default |

_Only stories with observed (`exact`) dates are counted; backfilled (`approx`) dates are excluded so estimates stay honest. A size switches from default to observed once it has ≥3 samples. **Days/point** is the story-point estimation baseline: it starts at the flat one-day-per-point assumption and recalibrates to the observed ratio (median days ÷ baseline points) as real `started`/`completed` dates accumulate. Use it to sanity-check the `size:` you assign to a new story._

---

_Derived from `docs/stories/` + `docs/project/epics.md`._
