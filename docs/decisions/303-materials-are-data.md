# ADR-303: The kernel holds a material schema, not materials

**Status:** Accepted 2026-12-01.

## Context

Some kernel operations need to know what a surface will be made of. A
fold needs to know how far the sheet may stretch; a flat pattern needs a
sheet's size, its kerf and the smallest radius it bends to. The easy
design is a list of materials in the kernel: plywood, steel, felt. That
list would never be complete, its numbers would be the kernel's guesses
rather than a fabricator's figures, and every new material would be a
kernel release.

## Decision

**No material kinds.** The kernel holds no materials and never names
one. It holds a schema of the properties a material states, and reads
the limits a given material states.

**The schema** (`MaterialSpec`), in model units (meters), with strains as
fractions and angles in radians:

| Property | Meaning |
|---|---|
| `id`, `name` | A stable key a document stores, and what a person reads. |
| `direction` | The main direction (a sheet's grain, a fabric's warp), or `none`. |
| `stretch` | The largest tension and compression strain, along and across the main direction. |
| `bias` | The largest shear angle between the two directions (woven cloth). |
| `fiberStrain` | Strain along the fibers themselves; about 0 for cloth that shears rather than stretches. |
| `bend` | The smallest bend radius about an axis along and across the main direction; absent for a limp material. |
| `compensation` | How much a piece is cut short so it is in tension once installed (membranes). |
| `seams` | The joints it may be joined with, each with its allowance. |
| `stock` | Sheets of a size, or a roll of a width. |
| `thickness`, `kerf` | The sheet's thickness and the width the cut removes. |
| `source` | Where the numbers come from. |

**Presets live outside.** Materials reach the kernel as data, a JSON
library validated on the way in. The repository ships four starter
libraries (plywood, sheet metal, fabric, membrane) as examples, with
planning values and their sources; a fabricator's own figures replace
them.

**What reads them.** An operation that needs a limit takes it from the
spec it is given, never from a default for a named material. Fold takes
a material's stretch limits (along and across its grain) as the strain
it may allow; given none, it allows none and folds rigidly (ADR-123).

**Affordance, not policy.** The kernel reads the limits and reports what
they allow. Which material to use, and which choices to offer a person
around it, belong to the host.

## Consequences

- A new material is a JSON record, not a kernel change.
- The kernel's answers are only as good as the numbers it is given, and
  it says where those numbers came from.
- Properties a future operation needs are added to the schema as
  optional fields, so older libraries stay valid.

## In the code

- `packages/kernel/src/core/analysis/Material.ts`, `packages/kernel/src/core/analysis/MaterialStrain.ts`
- `materials/plywood.json`, `materials/sheet-metal.json`, `materials/fabric.json`, `materials/membrane.json`, `materials/paper.json`, `materials/plastics.json`
