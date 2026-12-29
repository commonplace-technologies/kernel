# ADR-127: Imported NURBS surfaces are held at their own degree

**Status:** Accepted, October 2026. Built.

## Context

The kernel held NURBS surfaces of degree 3 by 3 (ADR-035), raising
lower degrees exactly. In the 153 example `.3dm` files published with openNURBS, 484 imported
surfaces had a degree above 3 in at least one direction, most often 3 by
5; 17 were rational. None could be reduced to cubic exactly: the
relative fourth differences of their nets ran from 7·10⁻⁷ to 0.17.
Reducing them would be a fit, and the kernel does not fit a surface where
the exact one can be held. These faces were refused, and the rest of
their solids were faceted with them.

What the kernel already had: edges of any degree (`bezier-general` and
`rational-bezier-general` curves), a face kind that carries its surface
by value (`trimmed-patch`), and patch math whose degree was fixed at 3
only as a parameter.

## Decision

### D1. A new surface value, not a new face kind

`NurbsSurfaceFaceSurface` (`kind: 'nurbs-surface'`) holds a clamped,
possibly rational NURBS surface of degree 1 to 11 in each direction (11
is the highest degree Rhino allows), with its full knot
vectors, by value. It is a member of the grid surface values
(`GridSurfaceValue`) and a surface a `trimmed-patch` face may carry. No
face is a bare `nurbs-surface`.

A surface of degree 3 or less in both directions keeps the earlier
path (raised to 3 by 3, `nurbs-surface-bicubic`). Nothing that was exact
changes how it is stored.

### D2. Exact, at the surface's own degree

Nothing is fitted or reduced. Evaluation, partial derivatives and
subdivision use the surface's own degree. The Bézier decomposition is
the same knot insertion to full multiplicity as ADR-035, with the degree
as a parameter, giving rational Bézier patches of degree (p, q). Edges
along the surface are `rational-bezier-general` curves of the same
degree.

### D3. Read-only geometry

The net is never edited. The face can be moved, turned, mirrored and
scaled, cut by a Boolean or an imprint (a new trim on the same
surface), and exported. An operation that would need to change the
surface refuses with the reason it already gives for a trimmed patch.

### D4. Export

STEP writes `B_SPLINE_SURFACE_WITH_KNOTS` (or its rational form) at the
surface's own degrees.

### D5. First paint stays small

The new math is in the lazily loaded parts of the package. What the
eagerly loaded part gains is the JSON shape and its reader.

## Consequences

- On the corpus, exact imported faces went from 1,318 to 1,897, and
  refusals for degree went from 479 to none. A surface above degree 11,
  or one with no NURBS form, is still refused.
- Every reader of a grid surface that switches on its kind handles the
  new case; the union is closed, so the type checker finds them all.
- A degree (p, q) sub-net costs (p + 1)(q + 1) homogeneous points instead
  of 16: 24 for a 3 by 5 surface, 1.5 times as many.
- Not decided here: authoring of any kind on such a surface, degree
  reduction, and a bare `nurbs-surface` face kind.

## In the code

- `packages/kernel/src/core/math/NurbsSurfaceMath.ts` (`NurbsSurface`, `MAX_NURBS_DEGREE`)
- `packages/kernel/src/core/math/GridSurface.ts`, `packages/kernel/src/core/half-edge/TrimmedPatch.ts`
- `packages/kernel/src/core/half-edge/FaceSurface.ts` (`NurbsSurfaceFaceSurface`)
- `packages/kernel/src/core/io/brep/BrepGeometry.ts`
- `packages/kernel/src/core/io/generated-import/`
