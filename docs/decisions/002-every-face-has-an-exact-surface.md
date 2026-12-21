# ADR-002: Every face has an exact surface, and the surfaces are paper

**Status:** Accepted 2026-04-08. Widened 2026-04-16 (a face may have holes)
and 2026-05-12 (doubly curved patches admitted for import and explicit
use). Amended 2026-12-09: decision 1 names `(u, v)` trims as the general
way an edge lies on a curved face, and decision 4 says what a carried
patch is and is not promised.

## Context

The kernel began as a half-edge mesh of flat faces ([ADR-001](001-half-edge-data-structure.md)).
Arc edges came next, and they broke the flat assumption at once: offsetting
a face with an arc in its outline made a side "face" bounded by one curved
edge and three straight ones. That is not a plane, not a cylinder, and not
any surface at all. Rendering it as a bilinear patch hid the problem; it
did not answer it.

Two answers were possible. One is to become a general boundary
representation: faces point at arbitrary NURBS surfaces and carry trim
curves in parameter space. The other is to choose a small set of surfaces
that the kernel can hold exactly, build every tool from them, and grow the
set one justified kind at a time.

The kernel is for architecture built from sheet: plywood, sheet metal,
card, glass, formwork. Sheet bends in one direction without stretching.
The surfaces it makes are flat, ruled (a straight line swept along two
rails) and developable (ruled surfaces that unroll flat with no stretch).

## Decision

1. **Every face has a surface `S(u, v)` it lies on exactly**, and a closed
   outer loop, with any number of inner loops (holes) as ordinary
   half-edge cycles on the face. The loops are the trim: there is no
   second trim structure beside them. Each edge of a loop is held
   exactly in one of two ways: as a curve of its own that lies on the
   surface (a line, an arc, an ellipse, a Bézier), or as a curve in the
   `(u, v)` of the surface it lies on, evaluated through that surface.
   The second is the general mechanism, not an exception made for one
   case: a window outline on a ruled wall
   ([ADR-026](026-cutting-through-curved-walls.md)), each use of an
   imported trimmed patch's edge, the rim of a bump raised on a wall, and
   an intersection curve between two curved faces (which carries both
   faces' parameters) are all edges held this way. A new surface kind
   takes its edges the same way, through its own `(u, v)`.
2. **Ruled surfaces are the core of the vocabulary.** A ruled face is
   `S(u, v) = (1 − v)·A(u) + v·B(u)` between two rail curves `A` and `B`.
   Cylinders, cones, twisted quads, hypars and the general developable all
   live here. Whether a ruled face is developable is a property of its
   geometry, which the kernel tests and certifies (the torsal condition:
   the scalar triple product of the directrix tangent, the ruling and the
   ruling's derivative is zero at every sample, which is Gaussian curvature
   `K = 0`); it is not a separate kind.
3. **The vocabulary grows by decision, not by drift.** Each kind beyond the
   ruled core arrives with its own record and full coverage: tessellation,
   picking, bounds, unfold, developability, the validator, offset, the
   intersection solvers, save and load. The current list is in
   `FACE_KIND_TIER` (`FaceKindTier.ts`): planar, ruled, n-sided ruled
   chains, developable Bézier, tangent developable, cut ruled faces
   (`trimmed-rail`), patches on a host face, and, as fallbacks for
   imported or explicitly built geometry, bicubic Bézier and NURBS
   patches.
4. **Doubly curved patches are admitted, not encouraged: carried, not
   guaranteed.** A bicubic or NURBS patch (imported, or built explicitly)
   is held exactly: a move or any affine map, a save and a STEP export
   keep its own surface, and the exact Boolean cuts it along its true
   intersection (a fallback says how many faces it left faceted). But the
   promises the kernel makes about paper surfaces do not hold on it: it
   is not developable, so unfold never lays it out exactly (refused, or
   approximated with its stretch reported); a push shifts it rigidly
   rather than offsetting it, or is refused; edge treatments refuse its
   edges. The query API says which faces these are (`FaceRecord.carried`),
   the developer guide lists what each verb does with one
   (`docs/kernel/QUERY.md`), and a test pins that list.
5. **No spheres, tori or general blends** as authored face kinds. See
   [ADR-125](125-edge-treatment-not-general-blends.md) for rounds and
   [ADR-134](134-recognize-dont-add-face-kinds.md) for imported cylinders
   and cones.

## Consequences

- A curved face is a curve, not a mesh. Triangles exist only for drawing.
- A flat pattern is exact when the surface is developable, and marked
  approximate, with its stretch, when it is not.
- Some shapes cannot be modeled directly. That is the point: the kernel is
  not a general B-rep kernel, and does not try to be.
- Each new face kind is expensive (on the order of a hundred files name
  each existing kind), which is what keeps the vocabulary small.

## In the code

`packages/kernel/src/core/half-edge/FaceSurface.ts`, `packages/kernel/src/core/half-edge/FaceKindTier.ts`,
`packages/kernel/src/core/analysis/Developability.ts`, `packages/kernel/src/core/analysis/Unfold.ts`.
