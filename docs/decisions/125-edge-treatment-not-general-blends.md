# ADR-125: A round is an edge treatment; the kernel makes no general blends

**Status:** Accepted 2026-10-29. D1 and the exact cases of D3 bind; the
corner rule D7 was added the same day.

## Context

A general blend, what solid modelers call a fillet, is the envelope of a
ball rolling along the edge between two faces. Making it robust is most of
what separates a mature solid kernel from a young one:

- **The surfaces are outside the vocabulary.** Between general surfaces the
  envelope is not a cylinder, cone or torus, and in general not rational.
  Kernels fit a NURBS surface to it within a tolerance, which is a face the
  kernel never has exactly: facets in a finer coat.
- **The tangent curves need general surface intersection**, and the output
  is again a fitted curve.
- **Vertex blends are a topology problem with many answers**, and
  commercial kernels still fail on them.
- **Fitted faces bring tolerances everywhere downstream**, because their
  edges no longer meet exactly.

The markets that need general blends are molded and machined products,
where a ball-end mill or a mold tool cuts the surface the blend describes.
Architects and fabricators make rounds by a process at a scale where the
geometry is the process's business: a weld bead dressed with a grinder, a
router's roundover bit, a break edge on a plate, a bullnose on a stone
sill. The drawing says "R3 typ.", and the shop makes it.

Masons worked the same way. A medieval mason defined a molding by its
profile, and the junctions followed from cutting the block to the
templates.

## Decision

**D1. No general blends.** The kernel does not build rolling-ball blends
between general faces, or vertex blends of any kind. This holds until
there are building-sized robots with ball-end mills.

**D2. A round the kernel does not build is a fabrication note,** a radius
and a process on an edge, not geometry. The model keeps its sharp edge.

**D3. The kernel builds a round only where the exact result is in the
vocabulary**, by closed forms with no surface–surface solve:

| Case | Surface | Lands on |
|---|---|---|
| Constant radius along a straight edge between two flat faces | cylinder | a `ruled` face between arc (or ellipse) rails |
| Radius varying linearly along such an edge | cone | a `ruled` face between conic rails |
| Constant radius along a circular edge between a plane and a coaxial cylinder or cone | torus | the patch kind |

The first row is built. A case that cannot be made exactly is refused with
its reason, never faceted.

**D5. Imported fillets stay what they are.** A blend that arrives exact
keeps its surface; the kernel does not convert it.

**D7. A corner is the intersection of the rounds.** Late German Gothic
masonry (the *Durchdringung* of Benedikt Ried and his contemporaries) ran
moldings straight into each other and let the stone show where they met.
Where rounds meet, each round's surface runs on until it meets its
neighbors', each pair meets along their exact intersection curve, and
there is no corner patch. At a square box corner with three equal radii
this is the corner of the Steinmetz tricylinder. A round meeting a
curved end face stops at a crease where the two surfaces cross.

Built 2026-12-09 for a straight convex edge between two flat faces
(`packages/kernel/src/core/verbs/filletCrease.ts`): the verb subtracts, by the exact
Boolean, the region between the edge's two tangent planes and its
cylinder, run on past both ends until it clears the faces there. Equal
and unequal radii, two or three rounds at a corner, and corners of any
angle come out exact. Still refused with `vertex-blend`, each with its
reason: an inside (concave) edge meeting another round; a round whose cut
would go on into the solid past its corner; and a cut the exact Boolean
cannot make, which names that another order may work (a large round
after two small ones at the same corner).

## Consequences

- No fitted blend faces, and no tolerances introduced to hold them.
- Rounds that are cylinders and cones are exact and unroll flat.
- Some shapes common in mechanical CAD are out of scope by design.

## In the code

`packages/kernel/src/core/half-edge/SolidEdgeFillet.ts`,
`packages/kernel/src/core/verbs/filletSolidEdgeVerb.ts`,
`packages/kernel/src/core/verbs/filletCrease.ts`,
`packages/kernel/src/core/verbs/filletCornerVerb.ts`.
