# Plan 080: arrangement consolidation, one planar arrangement for split, erase, merge and imprint

**Status:** First version 2026-11-24 (slices A0–A6, built or measured
and stopped by 2026-11-29; their record is kept below under
[The A0–A6 record](#the-a0a6-record)). Rewritten 2026-12-19 as one of the
four 1.0 architecture plans: slices P0–P9, none started. A plan, not a
schedule: each P slice is built only when one of the triggers in
[When to build](#when-to-build) fires.
**Decision record:** [ADR-080](../decisions/080-planar-faces-from-arrangements.md)
**Part of:** the four 1.0 architecture plans (the mesh behind a handle
API, workspace packages, this one, and one tessellator with one NURBS
core).

## The problem in one paragraph

ADR-080 says the flat faces on a plane are read off one 2D arrangement of
the curves drawn on that plane, so that "split, merge and heal cannot
disagree, because none is implemented on its own." That is true of a
line drawn on a free sketch plane or on a cluster of coplanar faces the
arrangement adopts. It is not true of the kernel as a whole. On main
(19 December 2026) a flat face is split, merged or healed by four different pieces
of code, which decide the same question (which regions of this plane are
faces, and which face is which) in different ways, with different
tolerances. Each rule a face must keep (its id, its tags, its color, that
its loop does not run back along itself) has had to be written once per
piece. This plan makes the arrangement the one place that decides, and
turns the others into callers of it.

## What is true on main, 19 December 2026

### Four engines decide the faces of a plane

| Engine | Where | How it decides | Who calls it |
|---|---|---|---|
| **The arrangement** | `packages/kernel/src/core/arrangement/` (9,781 lines without tests): `Arrangement2D`, `ArrangementSync`, `ClusterAdoption`, `ClusterSync`, `EntangledSyncPlan`, `LoopFill`, `SketchPlaneDraw`, `ArrangementErase` | A doubly connected edge list (DCEL) of the plane's segments, arcs and Béziers. Input is welded within 10⁻⁹ of the arrangement's own diagonal; after that every turn and orientation is the sign of Shewchuk's adaptive-precision `orient2d`, and containment is the even–odd (crossing-number) ray test on the welded coordinates. Cells are matched to faces through an interior point of each cell | A draw on a free sketch plane or an adopted face cluster (`drawSegmentRouted`); an erase there (`tryArrangementErase`, `tryClusterErase`). Also read as a library by the hidden-line drawing (`ViewDrawing.ts`) and sections (`CrossSection.ts`), which do not change the mesh |
| **Region tracing** | `packages/kernel/src/core/half-edge/FaceRegion.ts` (`rebuildFaceRegion`, 1,014 lines, with `FaceRegionLoop.ts` and `FaceRegionHoles.ts`) | Face tracing on the stored vertex rings (ADR-109): the next half-edge of a cycle is the first ring member after the current half-edge's twin that is on the face or a wire in it (`stepRegion`), the Heffter–Edmonds rule for the faces of a rotation system. Whether an edge divides is read off the traced cycles; outline or hole is the sign of the loop's area about the face's own normal. No weld: it trusts the ring order the vertex sorts wrote | `splitFace` and `splitFaceAlongCurve` (13 calls in 7 files: the plain edge the drawn route falls back to (`MeshMakeFaceEdge`), curved edges drawn on a face (`MeshCurvedEdges`), the imprint, ruling cuts, `PatchFill`, the curved fold, the BSP engine's warped-face split), the second erase (`legacyEraseEdges`), the coplanar merge (`MergeController`), the exact Boolean's seam heal (`FlatFaceHeal.healSeams`, through the merge), file load (`HalfEdgeMeshIO`), `TurnedNotch` |
| **The imprint's planner** | `packages/kernel/src/core/half-edge/Imprint.ts` (2,232 lines) and `ImprintMonogon.ts` | For each face and each curve: the curve's crossings with every edge of the face (K1), each stretch between them classified inside, outside or on the boundary by its midpoint, then one `splitFaceAlongCurve` per stretch whose ends are on the outer loop, or an island for a closed curve inside | Imprint Intersections, the exact Boolean (`SolidImprint`), the self-union |
| **The self-union's own tracer** | `packages/kernel/src/core/half-edge/SelfUnionFlat.ts` (`straightCells`, 717 lines in the file) | For a drawing of straight lines only: every pair of segments tested against each other in floating point within a tolerance (all pairs, O(n²)), corners ordered round each vertex by `Math.atan2`, components by union–find. A drawing with arcs or Béziers goes to `Arrangement2D` instead | The flat faces of a self-crossing shell (ADR-108 Layer 4) |

Beside these, a fifth piece, `HoleBridge.ts` (952 lines, ADR-108 K9
row 2), has its own case analysis for a line drawn across an opening of
a flat face, because region tracing would otherwise make a face over the
opening.

### Whether two faces are on one plane is decided three ways

- `PlanarClusters.faceLiesOnPlane`: the cluster the arrangement adopts.
- `EraseController.facesAreCoplanarFlat`: whether an erase heals two
  faces into one or kills them.
- `MergeController`: a dihedral gate plus a sag budget measured against
  the render deviation, and, for a Boolean's pieces, the plane each piece
  was cut from (`SourcePlane`).

The comment above `MergeController`'s sag budget records that the first
two "must keep matching each other" by hand.

### The fallbacks still carry real traffic

Measured on the drawing-tool soak in November (1,500 sequences; to be
measured again in P0, see below):

- 3.3% of routed draws end in `legacyDraw` (380 of 11,362). Every one
  leaves a valid model. They are a long tail: the plane is one the
  arrangement will not adopt because a face off the plane meets it
  (census code C10, 187 draws) or the segment is off the sketch plane
  (B5, 198), and the entangled routes then decline in a few dozen
  different ways, none behind more than 69 draws.
- 31% of erases end in `legacyEraseEdges` (123 of 392). Most are not
  planar at all: an edge of a solid between two faces at an angle (E10,
  73) or a free wire off any plane (B1, 42).

The census of the arrangement's declines (`DeclineCensus.ts`) holds 170
classified sites; the raw ratchet (`DECLINE_SOURCES`) counts 248.

### What one rule per engine has cost

Rules a face must keep have been written once per engine. Since the
kernel moved here:

- Face identity, tags, color and lineage: "Keep a face's tags and hidden
  flag when a drawn line splits it (#513)" wrote it for the arrangement
  (`SplitSourceFace.ts`); "Keep face ids through cuts and rebuilds
  (#518)" wrote it again for region tracing, the imprint, the monogon
  imprint, the merge and the seam heal; "Keep a face's color through cuts,
  pushes and Booleans (#533)" touched the arrangement, the imprint and the
  monogon imprint again; "Report what became of each face an edit touched
  (#525)" added the `became` map on both sides.
- A face whose loop runs back along itself: caught in the arrangement's
  quick loop fill by "Loop fill: leave a loop that runs back along itself
  as lines (rule 43) (#491)", in the BSP re-fit and the Offset slide by
  their own calls to `faceFoldsBack`; the open validator issue for it
  (https://github.com/commonplace-technologies/kernel/issues/444) lists
  three fold-backs each caught only by a check written for that one path.
- A line across a notch swung through by a Move had to be taught to
  `HoleBridge` separately ("Move: divide a face whose line-closed notch
  swings through the line (#324)"). In an arrangement a line across an
  opening is a segment like any other, and which side is face follows
  from the cells.
- The self-union notes that a face imprinted with several crossing curves
  at once does not get the cut where one crossing meets another, which is
  why it draws such faces in their plane instead. That is the imprint and
  the arrangement disagreeing about the same flat face.

None of these is a wrong answer shipped. Each is a fix written twice or
three times, and a class of bug that can come back on whichever path did
not get the fix.

## The A0–A6 record

The first version of this plan (2026-11-24) set out to retire the
draw and erase fallbacks by burning down the arrangement's declines. What
it built and what it measured, before kernel development moved to this
repository:

| # | Slice | Outcome |
|---|---|---|
| A0 | Measure, read-only | Built 2026-11-25; numbers below |
| A1 | A per-draw `DrawSession` replaces the module's three mutable globals | Built 2026-11-25; a lint rule forbids module-scope `let` in the arrangement files |
| A2 | Speculative routes run on the live mesh inside a journal checkpoint instead of on a copy of the mesh | Built 2026-11-29 (`LiveSpeculation.ts`): a route that declines or throws is rolled back from the change journal, an entity it removed put back as the same object, so a vertex a tool holds stays live. `mesh.clone()` is gone from the module |
| A3 | Index `Arrangement2D` | Built 2026-11-25: a uniform hash grid over vertex and straight-fragment boxes (`IdGrid.ts`, `ArrangementIndex.ts`). Candidates come back in id order and keep the exact tests, so the arrangement is bit-for-bit the unindexed one (`Arrangement2D.index.test.ts`). A draw on a plane of 5,299 edges went from 3.3 s to about 0.1 s; building that plane by drawing, 71 s to 4.4 s |
| A4 | Split the router module by job, mechanical moves only | Built 2026-11-25: `ArrangementFaceSync.ts` (the router), `ArrangementSync.ts`, `ClusterAdoption.ts`, `EntangledSyncPlan.ts`, `ClusterSync.ts`, `LoopFill.ts`, `SketchPlaneDraw.ts`, `ArrangementErase.ts`, each under 1,200 lines |
| A5 | One erase | Measured and stopped 2026-11-25: of 392 erases on the drawing-tool soak, 123 went to `legacyEraseEdges`, and they were not planar erases the arrangement got wrong: an edge of a solid between two faces at an angle (E10, 73), a free wire off any plane (B1, 42). Deleting the second erase needs a boundary-edge erase first. Slice P4 below is that erase |
| A6 | Decline burn-down, one census family at a time | Measured and stopped 2026-11-28: see the table below. No family large enough to burn down alone; each about a day to teach the planner. Slice P7 below takes them up again, as constraints rather than one decline at a time |

### A0: cost of a gesture on a flat plane (2026-11-25, before A3)

A k × k grid of unit squares drawn as full-length lines, then probes on
the finished plane; medians of 4–5 gestures.

| k | edges | faces | build total | full-line draw | chord across one cell | erase one interior edge |
|---|---|---|---|---|---|---|
| 10 | 259 | 119 | 0.14 s | 13 ms | 35 ms | 23 ms |
| 25 | 1,399 | 674 | 2.6 s | 203 ms | 222 ms | 266 ms |
| 50 | 5,299 | 2,599 | 71 s | 3.3 s | 3.3 s | 3.5 s |

Every gesture cost about the same whatever it touched, growing with the
square of the plane's edges: 83% of the time was in rebuilding the plane's
arrangement, most of it testing each new segment against every fragment
already in. A3 removed that.

### A6: which declines reach `legacyDraw` (2026-11-28)

On the drawing-tool soak (1,500 sequences), 380 of 11,362 routed draws
(3.3%) reached `legacyDraw`, every one leaving a valid model. The first
route declined because the segment was off the sketch plane (B5, 198) or
the plane met faces off it (C10, 187). Their last refusals:

| Last refusal | Draws | What it is |
|---|---|---|
| `EntangledSyncPlan`: a face here would take the other face's half, with a gap mismatch at an anchor ring | 55 | a cell beside a solid's edge in the plane |
| `ClusterAdoption`: a flat face off the plane whose edges in it are not collinear | 69 | not flat; the fallback closes the loop across two planes |
| `EntangledSyncPlan`: a wire block's faces in two fans | 31 | |
| `SketchPlaneDraw.closesThroughSolid` | 25 | a loop through a solid's middle is no face of it, by design |
| `EntangledSyncPlan` ring and slot rows | 98 | six rows, 6–29 each |
| `ClusterAdoption` / `ClusterSync` cluster rows | 57 | five rows, 6–12 each |
| other | 50 | each class 6 or fewer |

This rewrite picks up from there with a different framing: not "burn down
the declines" but "one engine decides, and the others call it".

## Target

**T1. One entry decides a plane.** `resolvePlane(mesh, plane, change)`
takes a plane (frame and scale), what changes on it (curves to insert,
edges to remove) and a policy for new cells, and is the only code that
writes the loops of flat faces on that plane. Draw, erase, merge, the
imprint of flat faces, the seam heal and the self-union all call it.

**T2. One plane test.** Which faces and edges lie on a plane is one
function with one scale-relative band (ADR-083), used by cluster
collection, by the erase's heal-or-kill choice and by the merge. The
merge's sag budget stays, as the caller's choice of *which* faces to
join; once joined, their edges are projected into the plane and the
arrangement decides the cells.

**T3. Edges off the plane are constraints, not reasons to decline.** An
edge of the plane whose other side is a face off the plane enters the
arrangement as a fixed segment whose far half is never touched (as
cluster adoption already does for a cluster's side walls). An entangled
plane is then adopted rather than declined, and stacked shells on one
plane (ADR-108 K9 row 4) are two sets of cells over one arrangement, told
apart by the face each before-cell had.

**T4. One rule for what a new cell is.** A cell after the change gets the
state of the before-cell holding its interior point: a face's piece keeps
that face's tags and color, and one piece keeps its id (the one
`Arrangement2D.cellDiff` matches, as today);
a void stays a void, so a line across an opening divides the opening and
makes no face (what `HoleBridge` does by case analysis); empty plane
stays empty unless the caller's policy fills closed cells (a draw on an
open sheet). A cell that loses its boundary loses its face. Lineage and
the `became` map are written here once.

**T5. An edit on several planes is several plane edits, planned first.**
Erasing a solid's edge between two faces at an angle (E10) removes the
segment from each of the two planes' arrangements; on each, the cell
loses part of its boundary and the face dies. A free wire on no plane is
a plain edge kill, with no faces to derive. Every plane's result is
planned before any is written, as the imprint already plans points before
it cuts (so one plane's writes cannot invalidate another's plan).

**T6. Region tracing becomes curved-only, plus readers.** `rebuildFaceRegion`
stays for curved faces (a closed band's seam, a trimmed surface's loops)
and for the read-only questions (`faceHoldingWire`, `effectiveHoleCount`,
`facesAroundVertexRegion`). `splitFace` on a flat face routes to T1.

**Not in this plan:** the arrangement in a curved wall's own `(u, v)`
(`HostArrangementDraw.ts`), which is the same engine already; the
non-planar face finder for a loop closed across planes (ADR-003, in
`FaceDetection.ts`); the exact Boolean's selection and sew, which only
reach this plan through the imprint and the seam heal.

## Slices

Each slice is one pull request on main, independent of the others except
where the order column says so, and leaves the kernel shippable. Sizes
are thread-days of work including the gates, counted bottom-up from the
November slices (a census class taught to the planner took about a day
with its soak).

| # | Slice | Depends on | Size | Done when |
|---|---|---|---|---|
| P0 | **Measure, read-only.** Count, on the fuzz hunt's drawing and verb targets and the corpus regression record: how many flat-face writes each engine makes per verb; how often `legacyDraw` and `legacyEraseEdges` run and which census rows sent them there; how often the three plane tests disagree on the same pair of faces. Commit the counter as a script under `scripts/arrangement/`, so the numbers can be retaken | none | 1 | The tables above restated on this repository's main |
| P1 | **One plane test** (T2). Replace the three tests with one; where they disagreed in P0, the new one decides and each changed case gets a test | P0 | 2 | No disagreement left to count; fuzz hunt and corpus record unchanged, or each change explained |
| P2 | **The self-union draws through the arrangement.** `straightCells` goes; every flat group goes to `Arrangement2D`, as the curved ones already do. Removes the last floating-point angle sort that decides topology | none | 1 | Self-union fixtures and the overlap fuzz give the same regions; the file loses about 300 lines |
| P3 | **Merge and seam heal through the arrangement.** `mergeCoplanarFaces(a, b)` becomes: remove the edges between `a` and `b` from their plane's arrangement. The merge keeps its gates (which faces may join) and loses its topology | P1 | 2–3 | Merge, erase and Boolean fixtures pass; the face ids the `became` map reports are unchanged on the Boolean corpus |
| P4 | **One erase** (T5). An erase is a removal on every plane the edge lies in, plus a plain kill for a free wire. `legacyEraseEdges` and its A/B tests' legacy arm are deleted | P1, P3 | 3 | Erase fuzz green; no erase reaches a second path (the function is gone) |
| P5 | **The imprint of flat faces through the arrangement.** For a flat face, the imprint hands every curve on that face to one plane edit instead of one `splitFaceAlongCurve` per stretch; curved faces keep the per-stretch split. Crossings between imprinted curves on one face are cut, which today needs the self-union's detour | P1 | 3–4 | Imprint and exact Boolean fixtures and the corpus record unchanged, or each change explained; the self-union no longer draws a face only because several curves cross it |
| P6 | **Ellipse edges in the arrangement.** `Curve2D` admits an ellipse (ADR-107) on its own parameter, as it does arcs and Béziers. Today a cluster with an ellipse edge is not adopted (`PlanarClusters.ts` admits lines, arcs and Béziers) and falls to region tracing | none | 2 | A flat face with an elliptic hole is drawn on and erased through the arrangement |
| P7 | **Entangled planes** (T3, T4 for stacked shells). Adopt a plane that a face off it meets, with that face's edges as constraints. Taken one census family at a time, the largest first (a cell beside a solid's edge in the plane; a wire block whose faces are in two fans; the ring and slot rows), each its own pull request. The last one deletes `legacyDraw` | P1 | 7–10 in all, 1–2 a family | No routed draw reaches `legacyDraw`; `DECLINE_SOURCES` down by every row closed; two rows stay refusals by design (a loop through a solid's middle, a non-flat face meeting the plane) and are named |
| P8 | **Flat `splitFace` routes to the plane** (T6). `splitFace` on a flat face, `HoleBridge`'s flat cases and `TurnedNotch` call T1; region tracing keeps curved faces and the readers | P5, P7 | 3–4 | `HoleBridge.ts` keeps only what is not a plane edit, or is deleted; fixtures and fuzz unchanged |
| P9 | **A persistent arrangement per plane**, only on the speed trigger. Today every gesture rebuilds the plane's arrangement from the mesh (about 0.1 s at 5,299 edges; 4.4 s to build that plane by drawing). Keep the arrangement between edits, keyed by plane, and drop it when the change journal reports an edit on that plane that did not come through T1 | P8 | 3–5 | The speed trigger's case under its budget; undo, redo and load give the same cells as a rebuild (compared under test) |

All of it, P0 to P8: about 24–30 thread-days. P9 is extra and conditional.

Every slice runs: the full suite; the arrangement fuzz harnesses
(`ArrangementFuzz*.test.ts`, including the insertion-order test); the
fuzz hunt's drawing and verb targets on a same-main baseline (the same
buckets, or each new one explained); the corpus regression record; and
the census meta-test, whose ratchet only goes down.

## When to build

The plan is not built for its own sake. A slice starts when one of these
fires, and only the slices that the trigger points at:

1. **A bug class.** A defect (a fuzz hunt bucket, a corpus record, an
   issue) whose root cause is two engines deciding the same plane
   differently, or a fix that has to be written in a second engine to be
   complete. The first one starts P0 and the slice that removes the path
   it came through (a merge defect: P3; an erase defect: P4; an imprint
   defect on a flat face: P5; a draw that reaches `legacyDraw`: the P7
   family it belongs to). Two in a month in one area start the whole
   chain behind it.
2. **A speed problem.** A draw, erase or merge on a plane of 5,000 edges
   taking more than 100 ms, or the arrangement's rebuild taking more than
   a third of a verb's time in a profile of a real model. That starts P9,
   and P8 first if it has not landed.
3. **A new rule for faces.** A new property a face must keep through
   edits (as ids, tags and color were). Writing it once instead of four
   times is the cheaper path, so it starts P3, P4 and P5 first.

Until one fires, the fallbacks stay: each leaves a valid model today, and
the validator gate refuses any edit that would not.

## Risks

- **Weld versus trust.** The arrangement welds its input within 10⁻⁹ of
  the plane's diagonal; region tracing welds nothing. A Boolean's pieces
  or an imported tolerant edge (ADR-126) can be farther apart than that
  and still be one vertex in the mesh. P3 and P5 must read the mesh's own
  vertices as already welded (one arrangement vertex per mesh vertex)
  rather than weld again by distance.
- **Which piece keeps the id.** Region tracing gives the chord's twin
  side the old face; the arrangement gives it to the after-cell matched
  by mutual interior-point containment, else the larger
  (`Arrangement2D.cellDiff`). Hosts
  read ids through the `became` map, so P3, P5 and P8 compare that map
  on the fixtures and on the corpus, and any change is listed in the pull
  request.
- **Cost on the Boolean.** The seam heal merges many face pairs. Through
  P3 that is one plane edit per plane, batched, not one per pair; the
  Boolean corpus timings are a gate for P3.
- **Entangled planes are the hard part.** P7 is most of the size and has
  the most risk of finding a configuration the constraint model cannot
  express. Each family lands alone, and any family that turns out not to
  fit is written down as a refusal by name, as the two by-design rows
  already are.
