# Docket — Epic Taxonomy

> **Purpose:** The canonical list of business epics used to roll up project progress. Every user story's
> `epic:` frontmatter **must** be one of the canonical names below. The project dashboard groups all
> progress by these epics and maps each to a business capability + status. The generator errors on any
> story whose `epic:` is not on this list — this harshness is intentional, and is what prevents taxonomy
> sprawl as the backlog grows.
>
> **Format contract:** `generate-dashboard.mjs` parses the table below *positionally* — the four cells of
> each data row (`n | Epic | Capability | Status`) must appear in this order. Column headers can say
> anything; only the row shape matters.

## Sizing scale (T-shirt → points)

Stories are sized S/M/L/XL. Points feed effort-weighted completion % and the roadmap timeline.

| Size | Points | Rule of thumb |
|------|--------|---------------|
| **S** | 1 | Small, self-contained tweak (copy, color, single field, small fix) |
| **M** | 3 | A normal feature story (one screen/flow or one endpoint set) |
| **L** | 5 | Cross-cutting or multi-part feature (several screens + backend) |
| **XL** | 8 | Large initiative slice (new subsystem, deep cross-stack change) |

## Canonical epics → business capability & status

| # | Canonical epic | Business capability | Status |
|---|----------------|---------------------|--------|
| 1 | Onboarding | Getting a new user into the product | 🔧 In progress |
| 2 | Core Workflow | The primary thing the product does | 🔧 In progress |
| 3 | Reporting | Visibility into what's happened | ❌ Not built |

---

*Maintained by hand; the source of truth for the epic dimension of the project dashboard. Replace this
seed taxonomy with your own project's epics when adopting Docket — the three rows above are placeholders,
not a template you're required to keep.*
