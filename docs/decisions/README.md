# Decision records

Why the kernel is the way it is. Each record states a decision, what led
to it, and what it costs. They are public versions of the project's design
records, edited to stand on their own, and they keep the original numbers,
because comments in the code cite them that way (`ADR-108 D4`, `ADR-110
D8`). Where the code cites a numbered part of a record (D1, D2, …), the
public version keeps that number. A number cited in the code but not listed
here is a record that is not published.

Records numbered from 300 were first written in this repository.

Statuses are given as they stand now, with the date each decision was
taken. Later changes are folded into the text rather than kept as a trail
of amendments.

## What the kernel is

| Record | Decision |
|---|---|
| [ADR-002](002-every-face-has-an-exact-surface.md) | Every face has an exact surface, and the surfaces are paper: flat, ruled and developable, with a small, deliberate vocabulary |
| [ADR-134](134-recognize-dont-add-face-kinds.md) | Imported cylinders and cones are recognized on the existing kinds, not added as new ones |
| [ADR-125](125-edge-treatment-not-general-blends.md) | No general blends; a round is built only where it is exact, and is otherwise the fabricator's |
| [ADR-132](132-kernel-first-release.md) | The kernel is its own Apache-2.0 package, with a closed boundary and a public surface of operations, not structure |
| [ADR-037](037-kernel-in-typescript.md) | The kernel is written in TypeScript, with no native code |
| [ADR-300](300-verbs-and-the-validator-gate.md) | Every edit is a verb with typed refusals, `canRun` and dry runs; an edit that would leave the model invalid is refused |
| [ADR-306](306-public-api-stability.md) | Every export declares its tier, and the public surface is frozen in a file |
| [ADR-301](301-the-mesh-file-format.md) | A model saves as plain JSON of its exact records, with every id kept, versioned by date |

## Exact, or refused with a reason

| Record | Decision |
|---|---|
| [ADR-108](108-every-pair-intersects-exactly.md) | Every pair of entities intersects exactly, and the refusals that remain are a named list |
| [ADR-118](118-exact-boolean.md) | The exact Boolean (imprint, classify, select, sew), with a triangle engine behind it as a fallback |
| [ADR-034](034-non-manifold-policy.md) | Non-manifold input is refused at the boundary, by name, and each refusal is revisited; a point touch is kept and never shared between solids |
| [ADR-036](036-bsp-boolean.md) | The triangle Boolean behind the exact one: a BSP tree with exact signs, re-fitted onto the surfaces |
| [ADR-026](026-cutting-through-curved-walls.md) | Openings in curved walls are exact; a circle on a wall is a circle in its development, or a geodesic circle |
| [ADR-106](106-intersection-curves-of-ruled-surfaces.md) | The curve two ruled surfaces share is stored as their intersection, not fitted |

## Numbers

| Record | Decision |
|---|---|
| [ADR-083](083-exact-predicates-and-scale-relative-tolerances.md) | Topological decisions use exact sign predicates; tolerances are relative to the size of what is edited |
| [ADR-041](041-kernel-tolerances.md) | Tolerances are named, in one place, and counted |
| [ADR-126](126-tolerant-modeling.md) | Tolerant edges and vertices, for imported geometry only |
| [ADR-133](133-bsp-band-relative-to-operands.md) | The triangle Boolean's band is relative to its operands, never looser than 10⁻⁶ |
| [ADR-309](309-one-coincidence-decision-per-boolean.md) | A Boolean decides each coincidence once, and every later step reads that decision |
| [ADR-310](310-a-coincidence-stays-decided.md) | A coincidence a Boolean decided stays decided until the faces part past a wider band |

## Topology

| Record | Decision |
|---|---|
| [ADR-001](001-half-edge-data-structure.md) | A half-edge mesh |
| [ADR-109](109-vertex-ring-stored-apart-from-face-loops.md) | The ring of edges around a vertex is stored apart from the face loops |
| [ADR-110](110-more-than-two-faces-on-an-edge.md) | An edge may carry more than two faces |
| [ADR-006](006-faces-with-holes.md) | A face has an outer loop, inner loops, and a surface the loops trim |
| [ADR-080](080-planar-faces-from-arrangements.md) | Flat faces are derived from a planar arrangement, so drawing order does not matter |
| [ADR-043](043-edits-that-keep-a-face-kind.md) | An edit is analyzed against the face's kind before it is applied |
| [ADR-053](053-face-loops-decide-the-fan-order.md) | The face loops decide the order of edges around a vertex, not an angular sort |

## Curves and surfaces

| Record | Decision |
|---|---|
| [ADR-038](038-face-kind-tiers.md) | Face kinds in two tiers: the paper kinds people make, and the kinds import brings in |
| [ADR-009](009-developable-bezier-patches.md) | Developable Bézier patches, admitted by an exact test on their control points |
| [ADR-031](031-tangent-developable-surfaces.md) | Tangent developable surfaces, developable by construction |
| [ADR-107](107-ellipse-edges.md) | A stretched circle is an ellipse, and the ellipse is an edge |
| [ADR-302](302-paper-certificate.md) | Whether a face is paper is a certificate read in closed form, never a measurement |
| [ADR-035](035-a-nurbs-surface-is-one-face.md) | A NURBS surface is one face, with its patches as a cache, and comes from import only |
| [ADR-127](127-nurbs-surfaces-of-any-degree.md) | Imported NURBS surfaces are held exactly at their own degree, up to 11 |

## Operations

| Record | Decision |
|---|---|
| [ADR-014](014-offset-is-one-operation.md) | Offset is one operation, the same in both directions, and never makes a new object |
| [ADR-101](101-a-face-set-offsets-as-one-surface.md) | A face set offsets as one surface; the wall is the default |
| [ADR-100](100-a-bent-face-re-solves-its-neighbors.md) | A bent face re-solves its neighbors: twist, keep flat, or fold, never triangulate |
| [ADR-028](028-revolve.md) | Revolve is exact, on the face kinds the kernel already has |
| [ADR-029](029-sweep.md) | Sweep is exact where its pieces are, and says which frame carries the profile |
| [ADR-027](027-loft.md) | Loft rules each side between paired profile edges, or refuses |
| [ADR-117](117-patch-fills-four-edges.md) | Patch fills a frame of four edges with the exact Coons patch, on those edges, and keeps it filled |

## Sheet, fold and thickness

| Record | Decision |
|---|---|
| [ADR-123](123-rigid-folding.md) | Rigid folding: a flat sheet folds exactly about its creases |
| [ADR-135](135-sheet-thickness.md) | Thickness is read from the folded sheet, never stored |
| [ADR-303](303-materials-are-data.md) | The kernel holds a material schema, not materials |
| [ADR-308](308-glued-seams.md) | A glued seam matches within a stated gap, and is cut and glued unless asked to fold |

## Memory and agents

| Record | Decision |
|---|---|
| [ADR-122](122-kernel-memory.md) | Memory is cut where it is measured: a flat spatial index, a byte budget for caches, short counted ids |
| [ADR-307](307-an-agent-drives-the-kernel-through-its-verbs.md) | An AI agent drives the kernel through its verbs over MCP, and cannot leave an invalid model |

## How it is tested

| Record | Decision |
|---|---|
| [ADR-018](018-geometric-fuzzing-discipline.md) | Sequenced invariant fuzzing is the kernel's main quality discipline |
| [ADR-304](304-determinism.md) | The same edit on the same model gives the same result: no random draws, and ids name but do not order |
| [ADR-305](305-corpus-regression-record.md) | Public models are run against the kernel's own record, not scored |

See also [`docs/KERNEL_ARCHITECTURE.md`](../KERNEL_ARCHITECTURE.md) for how
the packages are laid out, and [`docs/limitations/`](../limitations/README.md)
for what is known not to work yet.
