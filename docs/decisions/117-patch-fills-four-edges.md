# ADR-117: Patch fills a frame of four edges, exactly, on those edges

**Status:** Accepted, October 2026. Built as the `patch` verb.

## Context

An opening bounded by four edges (left by erasing a face, or the free
border of a sheet) needs a way to be closed with a surface. The general
answer in other kernels is a freeform surface with a control net to edit.
That is not a direct way to model, and its control points are not
something the kernel's verbs work with: the kernel's verbs act on edges
and faces.

The kernel can already hold a rational bicubic Bézier patch exactly
(ADR-038), and the curves its edges carry (lines, circular arcs, cubic
Béziers) are all rational cubics or can be raised to one.

## Decision

The part labels are kept as the code cites them. D5, on when a host
shows the verb to people, is not a kernel decision and is left out.

### D1. Edge-driven, with no control points

`patch` fills a closed loop of exactly four edges with no face on that
side. The surface is the bilinearly blended Coons patch of the four
curves:

    C(u, v) = R_v(u, v) + R_u(u, v) − B(u, v)

where `R_v` is the ruled blend of the bottom and top sides, `R_u` that of
the left and right sides, and `B` the bilinear blend of the four
corners. No control point, weight or knot is exposed. The patch is
shaped by shaping its edges, with the verbs that already edit edges.

### D2. Exact when the fill is in the vocabulary

A Coons patch of four rational cubics is a rational bicubic, so the
fill is exact:

- **Polynomial sides** (lines and cubic Béziers): a polynomial bicubic,
  always.
- **Rational sides** (circular arcs below a half-turn, as rational
  quadratics raised to cubics): each side is first put in standard form,
  with end weights 1, by the reparametrization `wᵢ → wᵢ·cⁱ` and a scale,
  so the four sides agree at the corners in homogeneous coordinates. The
  Coons formula on the homogeneous points `(w·P, w)` is then a rational
  bicubic whose boundaries are exactly the four sides.

The result is a patch only when every weight of its net is positive.
Four arc sides of equal angle θ give an inner weight of `2q − 1`, with
`q = (1 + 2 cos(θ/2)) / 3`, which is positive below about 151 degrees.
A frame whose net has a weight that is not positive is refused
(`weight-not-positive`), or, with `divide`, divided in two: the pair of
opposite sides whose wider side turns more is split at its midpoints,
the midpoints are joined by an exact arc through the center of the fill,
and each half is filled.

Any other side (a curve of higher degree, a chain of several edges along
one side) is refused with its reason. The verb never returns facets.

### D3. The patch is built on the frame's own edges

The face is made on the four existing edges, not on new copies of them,
so the patch stays joined to the faces beside it. The edges keep their
curves exactly.

### D4. Edits keep it a patch

A filled face remembers that it is the Coons fill of its frame: the
model records the face and the half-edge its net starts on, and saves
the record with the model. After every edit, a record whose sides or
corners changed is filled again on the frame as it now is. A frame that
is no longer four sides (a side split, a face merged), or that the fill
refuses, drops the record, and the face keeps its surface as ordinary
geometry. This follows ADR-043: an edit keeps the face's kind.

### D6. The frame decides the surface

The Coons fill reproduces simpler surfaces exactly, so the fill takes the
simplest one the frame admits, in this order:

| Frame | Fill |
|---|---|
| All four sides in one plane | A flat face; no patch is made |
| Two opposite sides straight | The ruled surface between the other two; the Coons correction vanishes |
| Opposite sides translates of each other | The translation surface `a(u) + b(v)` |
| Anything else | A doubly curved rational bicubic patch |

The result reports which class it made. With `nudge`, a frame close to a
simpler class is first made exactly that class: two nearly straight
opposite sides become straight, or the far side of each pair becomes the
exact translate of the near one. No vertex moves; only edge curves
change, and only where every other face on a changed edge takes the new
curve as it is.

## Consequences

- An opening with four sides of lines, arcs or cubic Béziers closes
  exactly, joined to its neighbors, and stays a patch as its edges are
  edited.
- Only the flat and developable ruled fills are paper (ADR-302). A
  doubly curved patch is not, and the result's class says so before
  anything else is built on it.
- `patch` with `controls` and `weights` instead of `edgeIds` builds a
  free rational bicubic patch from a net, for a program that has one.

## In the code

- `packages/kernel/src/core/math/CoonsPatch.ts` (`coonsNet`, `standardForm`, `frameClass`, `widerPair`, `splitCoonsFrame`)
- `packages/kernel/src/core/half-edge/PatchFill.ts` (`fillFrameWithPatch`)
- `packages/kernel/src/core/half-edge/PatchFillRecord.ts`
- `packages/kernel/src/core/half-edge/PatchNudge.ts`
- `packages/kernel/src/core/verbs/patchFillVerb.ts`, `packages/kernel/src/core/verbs/bicubicPatchVerb.ts`
- [`docs/kernel/VERBS.md`](../kernel/VERBS.md)
