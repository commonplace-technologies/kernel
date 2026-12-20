# ADR-309: A Boolean decides each coincidence once, and every later step reads that decision

**Status:** Accepted, December 2026 (the owner, 18 December). Stage 1 is built: the sew keeps
one record of the vertices it judges one point (D1, D3), seeded by the
imprint's edge cuts; the imprint decides which end of a seam meets which
once, and the sew reads it (D4); the imprint reads an edge's end with
the sew's band (D2). Stage 2 is built (December 2026): the imprint pairs
each seam with its nearest partner, read once (edge–edge); it decides
once which corner of one solid lies on which flat face of the other, and
the classifier reads that decision (vertex–face, D4); a piece is "on" the
other solid by one test, alone or as the sample of a region; and a test
holds the record's band within the validator's (D5). Stage 3 (face–face)
is on hold, as D6 says.

## Context

A Boolean asks the same question many times: is this vertex of one solid
the same point as that vertex of the other, does it lie on that edge, on
that face? The imprint asks it to decide where to cut. The sew asks it
again to decide which ends to join. The classifier asks it to decide
whether a piece is on the other solid's boundary. The validator asks it a
last time to decide whether the result is valid. Each asks with its own
band, scaled by its own length, through its own arithmetic. In December
2026 the exact Boolean's modules held about 80 such distance tests in 22
files.

When two of those answers differ, the Boolean fails. The imprint leaves
two vertices 3e-9 apart and the sew joins them; the sew lends a vertex a
tolerance and a validator rule, scaled by a smaller length, does not see
it; a vertex is "on" a seam in one frame and "off" it when the operands
turn. Of the 108 fuzz-hunt fixes merged between 8 and 16 December, 34
were this failure: one question, two answers. It is also why the frame
bucket of the hunt still finds new cases after each fix: each fix brings
one pair of answers into line and leaves the rest.

The literature names this as the root of nonrobustness in geometric
computation (Hoffmann 2001), and says that widening a band does not cure
it: the edge of the band is as ragged as zero was (Kettner, Mehlhorn,
Pion, Schirra and Yap 2008). Approximate coincidence is not transitive:
A near B and B near C does not make A near C, so whichever step asks
first fixes an answer the next step may contradict. The two remedies that
work at a kernel's scale are:

- **Decide once** (Hoffmann's symbolic reasoning): reduce every decision
  to a few primary incidences, decide each once, and derive the rest from
  them.
- **Make coincidence an equivalence** (Segal 1990; Jackson 1995, the basis
  of Parasolid's local tolerances): entities within the sum of their
  tolerances are merged, so "the same point" is symmetric and transitive
  by construction, and a merge that would bring together things already
  judged apart is detected rather than discovered later.

ADR-083 already makes every flat decision exactly (Shewchuk's
adaptive-precision orientation predicates), so the flat answers agree.
This record is about the decisions that cannot be exact: coincidence
within a band, and every decision on a curved face.

## Decision

**D1. One record per Boolean.** Before it cuts, the exact Boolean builds a
*coincidence record* of the two operands: which vertex of B is the same
point as which vertex of A, which vertex lies on which edge (with its
parameter there), and, in later stages, which edges run together and
which vertex lies on which face. Each incidence is decided once, in
Jackson's order, from low dimension to high: vertex with vertex, vertex
with edge, edge with edge, then against faces. A piece made by a split is
compared again against what it was not yet compared with.

**D2. One band per pair.** Two entities coincide when they are within the
Boolean's band (ADR-133) plus both entities' tolerances (ADR-126), read
through the shared readers (`TouchBand.ts`). The sum, not the larger:
Jackson's rule and OpenCASCADE's. The length that scales the band is the
operands' size measured the same way in every frame (`rigidSpan`,
`shapeSpan`).

**D3. Coincidence is an equivalence.** Vertices judged the same are merged
into one class (a union–find). Each class keeps its *near value* (Segal):
the distance to the nearest vertex judged apart from it. A merge that would
make a class wider than any member's near value is a contradiction: the
Boolean refuses with `coincidence-contradicts`, naming the two vertices,
instead of building a result the validator would refuse, or one that
differs by frame. Segal re-runs the operation with larger tolerances
there; that costs 5 to 10 times as much and lets tolerances grow, which
ADR-126 D6 bounds. The owner decided on 17 December 2026 that a Boolean
whose answer would depend on how its operands are turned is refused in
every frame, and chose the code's name.

**D4. Later steps read, they do not ask.** The imprint splits an edge at
each recorded vertex–edge incidence and nowhere else for that reason. The
sew joins the vertices of one class, at the class's point, and joins no
other. The classifier reads a recorded incidence as "on". Where one of
these steps today makes its own distance test for an incidence the
record holds, the test is removed. The record is per Boolean and is not
saved.

**D5. Decide tighter than you check.** The band the record decides with
is never wider than the band the validator checks the result with at the
same entities: a vertex judged the same point as another is within every
rule's band of every face at it. A test pins this: the record's band at
each kind of incidence, against the validator's reader for it.

**D6. Stages.** Stage 1: vertex–vertex and vertex–edge, which the imprint's
end snaps and the sew's end merges decide today. Stage 2: edge–edge (the
imprint's seam partners) and vertex–face. Stage 3, held: face–face, the
near-coincident curved faces Jackson proposed face tolerances for. Each
stage is measured by the frame bucket of the fuzz hunt and by the corpus
record, and stops if it regresses either.

## What it costs

- About 8 to 12 thread-days for stages 1 and 2.
- A new refusal code, `coincidence-contradicts` (a public name, for the
  owner's review). Some Booleans that today give an answer in one frame
  and a refusal or a different answer in another will refuse in every
  frame. That is the intended trade: one answer, in every frame.
- The record costs a sweep over the operands' vertices and edges per
  Boolean, about n log n; it is built once and then replaces tests the
  steps make today.

## Alternatives considered

- **Widen or unify the bands only.** Done first (one length per body, the
  shared readers), and it helped. It cannot make coincidence transitive,
  and the edge of a wider band is as ragged as before.
- **Segal's backtracking.** Re-running with larger tolerances always gives
  a consistent boundary, but at several times the cost, with tolerances
  that grow under repeated Booleans.
- **Exact arithmetic everywhere.** Already the rule for flat decisions;
  curved intersections are roots of polynomials of high degree, and exact
  arithmetic over them is not practical in this kernel.
- **Controlled perturbation.** Removes degenerate cases by moving input
  slightly; a modeler's user expects a box exactly on a box to touch, so
  the degenerate case is the common one.

## References

- C. M. Hoffmann, "Robustness in Geometric Computations," *Journal of
  Computing and Information Science in Engineering* 1(2):143–155, 2001.
- D. J. Jackson, "Boundary representation modelling with local
  tolerances," *Proceedings of the Third ACM Symposium on Solid Modeling
  and Applications*, 1995, 247–254.
- M. Segal, "Using tolerances to guarantee valid polyhedral modeling
  results," *Computer Graphics* (SIGGRAPH '90) 24(4):105–114.
- K. Sugihara, M. Iri, H. Inagaki and T. Imai, "Topology-Oriented
  Implementation: An Approach to Robust Geometric Algorithms,"
  *Algorithmica* 27:5–20, 2000.
- L. Kettner, K. Mehlhorn, S. Pion, S. Schirra and C. Yap, "Classroom
  examples of robustness problems in geometric computations,"
  *Computational Geometry* 40(1):61–78, 2008.
