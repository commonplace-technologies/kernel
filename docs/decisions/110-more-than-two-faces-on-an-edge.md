# ADR-110: An edge may carry more than two faces

**Status:** Accepted 2026-10-14; built in phases from 2026-10-15.
Amended 2026-12-19: a Boolean does not share an edge between solids that
only touch along it (D7, D8).

## Context

Draw a rectangle standing on an edge of a box: a fin, a flange, a parapet
on a roof edge, a wall on the line between two floor slabs. The box edge
now has three faces. In a half-edge mesh each edge is two half-edges and
each half-edge has at most one face; the box's two faces already own both,
so the fin has nothing to own. The kernel refused it ("an edge of a solid
can only have two faces"), and refused attaching one shell to another along
an edge for the same reason.

The interim answer was a separate sheet with its own copy of the edge. The
model stayed manifold, but the fin was not attached: move the box's corner
and the fin stayed behind; erase the edge and the fin's copy remained; a
click on the edge found two coincident edges.

ACIS links the coedges of an edge in a ring of partners; Parasolid's
general bodies hold non-manifold topology; Weiler's radial edge structure
(1986) is the textbook form.

## Options

| | Radial ring of uses | One half-edge per face | Partial entities | Sheets plus a join record |
|---|---|---|---|---|
| What it is | An edge is one or more twin pairs ("uses"); `radialNext` links the faces of all uses round the edge | A ring of half-edges replaces `twin` | Partial vertex, edge and face records (Lee and Lee) | Today's sheet, plus a record that two edges coincide |
| Existing code | Fits: today's data is the one-use case | Every `twin` reader changes | A new kernel | Fits, but every operation must keep the copies together |

**Chosen: the radial ring of uses.** Every existing meaning of `twin` stays
defined: a box with a fin is still a closed box when walked through
`twin`, and the fin is still a sheet. It stores the ring round an edge the
way [ADR-109](109-vertex-ring-stored-apart-from-face-loops.md) stores the
ring round a vertex: a pointer, written only where it differs from the
default. The join-record option is the pattern
[ADR-034](034-non-manifold-policy.md) calls the worst of both: a growing
list of operations that must each remember a rule the data does not hold.

## Decision

**D1. An edge is one or more uses.** A use is a twin pair as before. A
two-manifold edge has one use, which is every edge in an ordinary model.

**D2. `radialNext` orders the faces round an edge,** by an angular sort of
the faces' tangents normal to the edge, about the edge's direction. On a one-use edge it is `twin`, and is not stored.
The order is computed when a face joins the edge and then stored, because
recomputing it from geometry can tie.

**D3. Which faces form a use.** A use pairs two faces adjacent in the
radial order and running opposite ways. A face joining an edge that
already has a full use gets a new use with a free side, so a closed shell
stays closed under `twin` walks however many faces are added.

**D4. A vertex has one ring per fan,** joined through the radial rings of
the edges the fans share.

**D5. Two counts.** Validator rule 14 (`V − E + F − H = 2(C − G)`) holds
on the uses, per closed shell, unchanged. The whole complex, counting each
edge and vertex once, satisfies `χ = b₀ − b₁ + b₂`, reported by an
optional rule.

**D6. One edge, one curve.** All uses of an edge share one curve.
Splitting an edge splits every use at one new vertex.

**D7. What operations do.** Drawing a loop along an edge with a full use
adds a use. Erasing an edge removes every face on it. Moving a shared
vertex moves every fan. Offsetting a face that owns the edge leaves the
fin on it. A Boolean's operands are the closed shells; an attached sheet
is carried, cut where the other operand crosses it, and stays attached
where its edge survives. A Boolean whose result has solids that only
touch along an edge keeps them apart: each solid has its own copy of the
edge, on its own vertices, and the edge has one use (amended 2026-12-19;
until then the edge was joined with a use per solid). An edge the
operands already shared, such as two shells drawn onto it, stays joined
where the result still holds it.

**D8. What changes in ADR-034.** A vertex may have more than one fan,
joined through edges with more than one use; two shells drawn onto an
edge may share it. Retired: the `manifold-edge` refusals. Kept:
`manifold-vertex-fan` for a vertex shared with no edge. Solids that a
Boolean leaves touching, at a point, along a line in a face or along an
edge, share nothing: ADR-034 property 5 covers all three.

## Consequences

- Fins, walls on slab edges and shells drawn onto one edge are modeled
  directly, and stay attached when anything moves. Solids a Boolean
  leaves touching along an edge are not attached: moving one leaves the
  other where it is.
- Booleans, export and closed-shell readers need no change: they walk
  `twin`, as before.
- A model with no such edge saves byte for byte as before.

## In the code

`packages/kernel/src/core/half-edge/RadialEdgeOps.ts`, `packages/kernel/src/core/half-edge/HalfEdgeMesh.ts`
(`radialNext`), `packages/kernel/src/core/half-edge/MeshValidator.ts`.
