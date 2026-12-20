# ADR-009: Developable Bézier patches

**Status:** Accepted 2026-05-07; rational rails 2026-05-11; the ruling
twist test added to admission later in 2026.

## Context

A ruled face whose rails are lines or circular arcs covers planes,
cylinders and cones. A designed curved panel (a sail, a curving band)
needs free-form rails, and it needs to stay developable, so that it
unrolls flat for cutting from sheet stock. Shelden's thesis (MIT, 2002)
gives the working condition for a ruled patch between two Bézier rails to
be developable, after Lang and Röschel ("Developable (1, n)-Bézier
surfaces", *Computer Aided Geometric Design*, 1992).

## Decision

One edge kind and one face kind are added: a cubic Bézier edge (four
control points) and a `developable-bezier` face, whose two rails are
cubic Bézier edges of its own boundary.

**D1. Non-rational first, rational later.** The first landing used
non-rational rails. Rational rails were admitted on 2026-05-11, with one
added condition (below).

**D2. Cubic.** The face's rails are cubic, the industry's design curve:
four control points per rail, eight per patch. Bézier edges of any degree
are admitted as wires, and the math is general, but the face kind stays
cubic.

**D3. Developability is a checked property of the face.** It is checked
at the validator and at load, not re-solved inside every edit step. An
edit that would break it is analyzed before it is applied (ADR-043), and
an edit that leaves the mesh newly invalid is refused (ADR-300).

**D4. Curve on the edge, constraint on the face.** The Bézier edge holds
the geometry; the face holds the binding that says which two edges are
its developable rail pair. The validator checks the pair.

**D5. A quilt is a set of faces.** Several patches sharing edges are
ordinary faces in the half-edge mesh. There is no quilt type; continuity
across a shared edge is a property of the geometry there, not of storage.

**D6. Make one rail and a family, not two free rails.** Two rails drawn
freely are almost never developable, so the operator takes one rail and a
ruling family (rulings parallel to one vector: a general cylinder; or
rulings through one apex: a general cone) and computes the partner rail in
closed form. In the public API this is `develop`.

**The admission test.** With `d_j` the ruling between the `j`th control
points of the two rails and `e_j` the `j`th edge of the first rail's
control polygon, a pair is admitted when:

1. **Ladder coplanarity:** `e_j · (d_j × d_{j+1}) = 0` for `j = 0, 1, 2`,
   each control quad flat, checked as a dimensionless ratio. The two end
   quads are necessary (they are the tangent planes along the end
   rulings); the middle one is the kernel's admission rule.
2. **Proportional weights** for rational rails: `w_B,j = k · w_A,j`, so the
   rational blend is a bilinear blend of the two rational rails.
3. **No ruling twist.** The ladder alone is not sufficient: every control
   quad can be flat while the rulings twist. Lang and Röschel characterize
   developable (1, n) patches by `det(a, a′, b, b′) ≡ 0` in homogeneous
   coordinates; its Bernstein coefficients are tested directly.

A saved face that fails the twist test is read back as a plain `ruled`
face, which is what it is.

**Parts** the code cites: F1 the curve, F2 the face, F3 the operator, F4
drawing, F5a rational rails, F5b Béziers of any degree as wires; §5 the
classification below.

**§5. What a single patch holds exactly.** Planar; general cylinder
(constant offset); general cone (uniform scale from an apex). A cone with
varying scale needs rational rails. A tangent developable is not a
single patch of this kind; it is its own face kind (ADR-031).

## Consequences

- Curved panels that unroll exactly, made from one drawn curve.
- A pair that fails the test is built as `ruled`, so the model says
  truthfully that it is not paper.

## In the code

- `packages/kernel/src/core/math/LangRoschel.ts`, `packages/kernel/src/core/math/RulingTwist.ts`, `packages/kernel/src/core/math/BezierMath.ts`, `packages/kernel/src/core/math/BezierGeneralMath.ts`
- `packages/kernel/src/core/half-edge/policies/DevelopableBezierPolicy.ts`
- `packages/kernel/src/core/half-edge/MeshValidator.ts` (rule 7.5)
