# ADR-035: A NURBS surface is one face, and it comes from import

**Status:** Accepted, May 2026. Widened to any degree up to 11 by
[ADR-127](127-nurbs-surfaces-of-any-degree.md).

## Context

The kernel's own faces are paper: flat, ruled and developable (ADR-002).
Files from other modelers bring NURBS surfaces, and the kernel must hold
them exactly to cut and export them without faceting.

A NURBS surface decomposes into rational Bézier patches, and the kernel
already had a face kind for one rational bicubic Bézier patch. The
obvious route was to build each patch as its own face. That loses the
surface: the patches are joined with the continuity the knots gave
them, and once each patch is a separate face with its own net, an edit
to one breaks the continuity with its neighbors. Keeping it would need a
constraint solve across the patches after every edit.

Two designs were weighed:

- **A.** One face kind holds the whole NURBS surface (its net, weights
  and knot vectors) as the single source of its geometry. The patches
  are a cache.
- **B.** One face per patch, with continuity constraints between them.

## Decision

**Option A.** A NURBS surface is one face, of kind
`nurbs-surface-bicubic`, holding the full surface by value: the control
net, its weights, and clamped knot vectors in both directions. A surface
of lower degree is raised to degree 3 exactly.

- **The patches are a cache.** Tessellation, ray casts, bounds and the
  other readers use the surface's decomposition into rational bicubic
  Bézier patches, computed on first use and kept on the face
  (`cachedPatches`). The decomposition is knot insertion (Boehm's
  algorithm) to full multiplicity at every interior knot, in
  homogeneous coordinates, in both directions in turn (Piegl and
  Tiller, *The NURBS Book*, §5.6). Adjacent patches share their seam's
  control points exactly.
- **Continuity is the surface's.** Nothing enforces it across patches,
  because there is only one surface.
- **NURBS faces come from import only.** There is no verb that authors
  a NURBS surface from a control net, and none that edits one. A NURBS
  face can be moved, turned, mirrored and scaled (a transform of its
  controls), cut by a Boolean or an imprint (a new trim on the same
  surface), and exported. The kinds people make stay the paper kinds
  (ADR-038).
- **Boundary edges** are rational cubic Béziers, the edge curve the
  kernel already holds.

Option B can still come later as a separate face kind; the rational
bicubic patch kind already covers a single patch.

## Consequences

- A face from a `.3dm` or STEP file whose surface is NURBS is held
  exactly, and its cuts stay on the same surface.
- An operation that would need to change the surface itself (offsetting
  or pushing the face, moving a control point) refuses with its named
  reason, and the model is unchanged.
- Higher degrees were refused at first; ADR-127 takes them in.

## In the code

- `packages/kernel/src/core/half-edge/FaceSurface.ts` (`NurbsSurfaceBicubicFaceSurface`)
- `packages/kernel/src/core/math/NurbsSurfaceMath.ts` (`decomposeNurbsSurfaceToRationalBezierPatches`)
- `packages/kernel/src/core/math/RationalBezierSurfaceMath.ts`
- `packages/kernel/src/core/half-edge/BrepShellBuilder.ts` (a B-rep reader's shells, with their shared edges)
