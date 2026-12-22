# Plan: one face tessellator, one NURBS core

**Status:** Tessellation built; NURBS partly built, the rest waiting on a trigger. The NURBS core (N1–N3) and the whole tessellation plan through T8 are built: every face of every mesh is drawn and measured by the tessellation core, and the second drawing path is gone (19–21 December, section 6). What is left (T9, N4–N7) is built only when a bug class or a speed problem points at that code (section 3).

**Decision records:** none new. The plan works under [ADR-002](../decisions/002-every-face-has-an-exact-surface.md) (every face has an exact surface; triangles are a reading of it), [ADR-006](../decisions/006-faces-with-holes.md) (faces with holes), [ADR-035](../decisions/035-a-nurbs-surface-is-one-face.md) and [ADR-127](../decisions/127-nurbs-surfaces-of-any-degree.md) (NURBS faces), [ADR-036](../decisions/036-bsp-boolean.md) (the triangle Boolean and its re-fit) and [ADR-304](../decisions/304-determinism.md) (the same input gives the same bits).

**Origin:** an independent engineering review of the kernel (November 2026) recommended "one tessellator instead of two, one NURBS math module instead of four". The plan was first written on 24 November 2026, before the kernel moved into this repository, and is kept under its first name because the code cites it as "plan 2026-11-24" with its slice names (T1, T2′, N3). This version, of 19 December 2026, is one of the four plans the kernel's 1.0 architecture rests on.

## 1. What is built

### The NURBS core

`packages/kernel/src/core/math/nurbs/NurbsCore.ts` (440 lines) holds the B-spline algorithms once, on plain arrays and with no kernel types, so the import oracle, the STEP reader and writer and the kernel all read it. The algorithms are from Piegl and Tiller, *The NURBS Book* (2nd ed.):

- the knot span search by binary search (A2.1);
- the nonzero basis functions by the Cox–de Boor recurrence (A2.2), and their derivatives (§2.3);
- the derivatives of a rational surface (A3.6, A4.4) and curve (A4.2), in homogeneous coordinates;
- knot insertion by Boehm's algorithm (A5.1);
- decomposition into Bézier pieces (A5.6), for curves and, row by row, for surfaces.

`NurbsMath.ts`, `NurbsSurfaceMath.ts`, `importNurbs.ts` and `StepNurbs.ts` now decompose, evaluate and insert knots through it. `NurbsCoreOnly.test.ts` is the gate: no other source file may write the Cox–de Boor recurrence.

### The tessellation core

The samplers that used to live inside the triangle Boolean's gateway are the core (slice T2′):

| File | Lines | What |
|---|---:|---|
| `RimSampler.ts`, `RimSamplerFrames.ts`, `RimSamplerSplits.ts` | 1,692 | One densification per edge, shared by the faces on both sides; the strip, rail and grid frames; a holed strip's rims split at its columns |
| `FaceSamplers.ts`, `HostPatchSamplers.ts` | 1,156 | `faceRoute`, the per-kind dispatch, and the samplers: flat faces, strips, twisted cells, `trimmed-rail`, grid regions, `host-patch` faces, bump walls |
| `SampledFace.ts`, `SamplingRule.ts` | 306 | The result (positions, `(u, v)` where the sampler placed one, triangles wound to the front) and the two density rules |

Two rules set how finely the core samples: `booleanRule(chord)`, what the triangle Boolean always sampled at, and `meshRule(deviation)`, the chord deviation a caller asks for, with what a mesh that is not re-fitted must hold (square cells on a twisted wall, no sliver dropped, loops sampled finer where they run closer than their chords sag).

Three emitters read it:

- **the triangle Boolean** (`TessellationGateway.ts`, 425 lines): the core's triangles as BSP polygons, tagged for the re-fit;
- **the mesh soup** (`MeshGLEmit.ts`, `halfEdgeToMeshGL`): one welded, indexed soup, for composition, sections, hidden lines, `writeStl` and the volume checks;
- **the viewport's grid fill** (`HostPatch.viewportFill`): `host-patch`, `trimmed-rail` and `trimmed-patch` faces and holed curved walls.

The reverse direction, a soup back to a mesh, is a different job and stays apart, in `MeshGLRebuild.ts`.

What slices T0–T4 found and changed is in section 6.

## 2. What is left

### Two face tessellators

This subsection describes the code as it was before T5–T8 (section 6), which removed the second path; it is kept as the reason for that work.

The viewport draws the other faces on a second path: `FaceTessellator.ts` (313 lines), which has two parts:

- `surfaceStrip` dispatches on face kind to four strip tessellators in `RuledSurface.ts`: `tessellateRuledFace` and `tessellateTangentDevelopableFace`, `tessellateRationalBezierBicubicPatchFace` and `tessellateNurbsSurfaceBicubicFace`, about 570 lines.
- `flatFill` is an ear-clipping triangulation (`earcut`) over the face's boundary as `EdgeTessellation` samples it.

`faceFillTriangles` reads the same two parts. Its readers are selection and hover highlights (`OverlayFaceFill`), face area (`FaceArea`), queries (`KernelQuery`), the imported shell's measure, sheet imprint and freeform shift.

So a fix to how one face kind is sampled can be needed twice, once in `FaceSamplers.ts` and once in `RuledSurface.ts`, and a bug can live in one path only. This has happened. A box drew as 84 triangles instead of 12 because of an 8-column minimum meant for twisted walls. That minimum was a display-path rule the core never had, and the fix (December 2026) was made in the display path's files.

### Measured on 19 December 2026

The NIST parts (11 STEP files, 2,775 faces) were read with `readStep`. Each was drawn with `kernelTessellation(mesh).frame(…)`, the drawing hosts receive, and emitted with the core at the same chord deviation.

| Face kind | Faces | Triangles: drawn / core | Faces whose rim points differ |
|---|---:|---|---:|
| `ruled` | 868 | 63,188 / 63,188 | 0 |
| `planar` | 635 | 8,479 / 10,541 | 186 |
| `planar`, with holes | 179 | 70,702 / 76,018 | 106 |
| `trimmed-patch` | 435 | 209,114 / 208,979 | 0 |
| `trimmed-rail` | 354 | 16,225 / 16,221 | 0 |
| `nurbs-surface-bicubic` | 304 | 49,792 / 89,337 | 304 |

What it shows:

1. **Ruled walls already agree.** The display path and the core give the same triangles and the same rims on every ruled face.
2. **Bicubic NURBS faces do not.** The display path draws them with 56% of the core's triangles. No rim point agrees on any of them: the display samples each Bézier patch on its own grid, while the core samples the face's edges once and shares the samples with the neighbors.
3. **The drawing has T-junctions between neighboring faces.** Two faces meeting along an edge should put the same points on it. When the drawn triangles of all faces are welded, the closed solids still leave open rim points on 10 of the 11 parts, for example 10,333 on CTC 02 and 10,217 on FTC 10, while the core's soup of the same solids leaves 0 to 6. The open points lie where a face drawn on the core (a `trimmed-patch` or `trimmed-rail` face) meets a face drawn on the display path (a flat face or a bicubic NURBS face). The gap is at most the chord deviation, so it may not show at ordinary zoom; it had not been seen in a screenshot. **Fixed 19 December** (section 6): the drawing now leaves 0 open rim points on all 11 parts.
4. **Speed.** Drawing all eleven parts took 15.5 s and the core's soup 10.8 s, in the same run, on four cores. That is not a like-for-like comparison: the drawing also inks edges and computes smoothed normals.

### One NURBS core, about twenty private Bézier evaluators

The B-spline side is single, but the Bézier side is not. Besides the core and the four modules that adapt it, these source files evaluate a Bézier curve or patch with code of their own (de Casteljau's algorithm or the Bernstein basis):

- **math:** `BezierMath.ts` (cubic), `BezierGeneralMath.ts` (any degree), `RationalBezierMath.ts`, `RationalBezierSurfaceMath.ts`, `PatchEval.ts` and `HomBezierEval.ts` (allocation-free, for the hot loops), `BernsteinEval.ts` (degrees 1 to 3 unrolled, for root searches), `CurveSurfaceSolve.ts`, `CurveIntersectionSolver.ts`, `FaceTrimRegion.ts`;
- **mesh and arrangement:** `Curve2D.ts`, `ClusterSync.ts`, `PanelSplit.ts`, `DiscCutterOutline.ts`, `TaperPivot.ts`, `SweepPathBezier.ts`, `IsoEdgeTighten.ts`, `GridDevelopability.ts`, `PageCurves.ts`;
- **readers and writers:** `importNurbs.ts`, `StepNurbs.ts`, `ifcSpline.ts`, `ifcSectioned.ts`, `ifcAlignmentWires.ts`.

Three routines are written more than once:

| Routine | Copies |
|---|---|
| Degree elevation | `BezierGeneralMath.ts` (any degree), `RationalBezierMath.ts` (quadratic to cubic), `StepNurbs.ts` |
| The product of two Bernstein polynomials | `CurveSurfaceSolve.ts`, `PanelSplit.ts`, `StepNurbs.ts` |
| Splitting a Bézier at a parameter (de Casteljau subdivision) | `BezierMath.ts`, `BezierKindSplit.ts`, `CurveSurfaceSolve.ts`, `PanelSplit.ts` |

Two gaps in the core keep copies alive:

- **A knot of multiplicity above the degree.** The core's Bézier decomposition assumes no interior knot is repeated more than the degree (a curve with a break in it). The DXF reader's spline split (`bezierPieces` in `dxfDraw.ts`) accepts such knots, so it keeps its own knot insertion.
- **Cubic only.** `NurbsMath.ts` still refuses any curve that is not cubic. Imported curves of other degrees go through `importNurbs.ts`, which is not cubic-only.

Most copies are small and correct. The cost is the one the core was built to remove: in November, three evaluators of one surface disagreed in the last bits. It returns wherever two copies read the same curve. An open nightly fuzz class has this shape: "kernel volume … but the surface encloses …" (35 hits from 8 to 19 December). One of its causes, fixed on 18 December, was two readings of one closed rail: the inversion from a point to `(u, v)` read the rail in its curve's own sense, while the strip that triangulates the wall read it the way its half-edge walks it.

## 3. When the rest is built

None of the remaining slices is scheduled. Each starts when one of these triggers fires, and the pull request that starts it names the trigger.

**Tessellation, T5–T8:**

- **Cracks seen.** A host sees cracks or sparkles along edges in a drawn model, or the drawing's open-rim count (above) is made a check and a change raises it.
- **Fixed twice.** In one quarter, a second fix to how a face kind is sampled has to be made on both paths, or a bug is found that only one path has.
- **Drawing too slow.** A profile of a frame or of the first paint shows the display path's strips or flat fill as a top cost on a model a host cares about.
- **New face kind.** A face kind is added or recognized (ADR-134's recognized kinds included) and would need a strip tessellator on the display path as well as a sampler in the core.

**NURBS, N4–N7:**

- **Disagreeing evaluators.** A wrong result is traced to two evaluators disagreeing about one curve or surface, as in the rail-sense case above.
- **A fix in a copy.** A bug is found in one of the private evaluators or in one of the repeated routines.
- **A missing capability.** A reader or verb needs something the core lacks: a knot of multiplicity above the degree, general-degree degree elevation, knot removal, a non-cubic curve where `NurbsMath.ts` is used.
- **Evaluation too slow.** A profile shows a private evaluator as a top cost, and the core, specialized, would be faster.

The measure above found rim disagreement in the drawing (finding 3). On 19 December the owner ruled it a correctness issue to fix before it shows, and it was fixed (section 6). The rest of T5–T8 was then built, 19–21 December (section 6), so the tessellation triggers above now apply to T9 only.

## 4. Slices: tessellation

Each slice is one pull request, flat on `main`. Each runs the Boolean suites, the corpus record for the suites it touches, the tessellation bench and the first-paint budget, because the display path is on first paint.

| # | Slice | Gate | Size (days) |
|---|---|---|---|
| T5a | **The measure as a check.** The comparison of section 2 as an environment-gated test, with two more columns: chord deviation (each triangle's centroid and edge midpoints projected onto the face's surface) and the drawing's open rim points per solid. Read-only. | Numbers in this plan | 0.5 |
| T5 | **Strips from the core.** `surfaceStrip` takes its triangles from `faceRoute` and `sampleFace` under a third rule, `displayRule(deviation)`: today's display density per kind, with per-vertex normals from the surface at each sample's `(u, v)`, not one normal per triangle. Holds what the drawing reads today: the ruled strip's columns, which the curvature ramp and the ruling overlay read (`rulingKFull`, `rulingQuadCount`); the corner slots a drag moves; an empty strip read as a surface with no triangles. The core first learns what only the display draws today: a twisted `ruled-chain` face, which the core refuses (`ruled-chain-unsupported`). | Ruled faces bit-identical (they agree today); NURBS faces: pixel diff only where rims move; open rim points 0 on closed NIST solids; bench no slower; first-paint budget held | 3–5 |
| T6 | **Flat faces from the core.** `flatFill` becomes the core's flat sampler, over rims shared with the neighbors. | Same as T5 | 1–2 |
| T7 | **Edges inked from the rims.** A drawn edge's polyline is the rim samples its faces were cut along (the core already publishes them, `edgeSampleIndices`, and the grid fill already inks from them), so an inked edge lies on its faces' triangles. | No edge drawn off its faces; edge pick unchanged | 1–2 |
| T8 | **Delete the second path.** `faceFillTriangles`' readers (highlight, face area, query, imported-shell measure, sheet imprint, freeform shift) read the core; `FaceFillTriangles.ts`, the strip half of `FaceTessellator.ts` and the four strip tessellators in `RuledSurface.ts` go. | One per-kind dispatch for triangles in `src` (`faceRoute`), held by a test like N3's; face areas unchanged within their tolerance | 1–2 |
| T9 | **One density, if it pays.** With one sampler, decide whether `booleanRule` and `meshRule` can be one rule. Measure first: how often the re-fits (`TrimmedRailRefit`, `TrimmedPatchRefit`, `LiveCurvedRefit`) run on the corpus, and what they cost. Since the triangle Boolean became a fallback whose answer is kept only when nothing is left faceted, the payoff is smaller than in November. | Re-fit counts down, no new miss; or a measured "no" recorded here | 2–3 |

Order: T5a first, then T5 → T6 → T7 → T8. T9 is independent and may never be built. Total T5a–T8: 6.5–11.5 days.

## 5. Slices: NURBS

| # | Slice | Gate | Size (days) |
|---|---|---|---|
| N4 | **Bézier in the core.** The Bézier routines move into `packages/kernel/src/core/math/nurbs/`, on plain homogeneous arrays as the B-spline ones are: de Casteljau evaluation and subdivision, the Bernstein basis and its derivatives, the product of two Bernstein polynomials, degree elevation, any degree, rational or not. The allocation-free readers the hot loops need (`PatchEval.ts`, `HomBezierEval.ts`, the unrolled degrees of `BernsteinEval.ts`) become its specializations, with the same operations in the same order. | Property tests against every copy it replaces, to the bit where the operation order is kept, to 1e-12 relative where it is not; bench of the curve–surface Newton–Raphson loop no slower | 2–3 |
| N5 | **The core's gaps.** Bézier decomposition with an interior knot of multiplicity above the degree (the curve is cut at the break); knot removal (Tiller's algorithm, A5.8) only if the STEP writer's compaction needs it; general degree in `NurbsMath.ts`. | The DXF reader's spline split through the core, its output identical on the DXF suite | 1–2 |
| N6 | **Copies retire, trigger by trigger.** A private evaluator or a repeated routine moves onto the core when a trigger in section 3 touches it, not all at once: each such move can change results in the last bits, and every one is measured on its own. | Corpus record unchanged, or changed only where the pull request says why | 0.5 each |
| N7 | **The gate grows.** `NurbsCoreOnly.test.ts` also refuses a new de Casteljau or Bernstein recurrence outside the core, against a list of the copies still allowed that may only shrink. | The list in the test | 0.5 |

N7 can land at any time; it costs nothing and stops new copies. N4 comes before N5 and N6.

## 6. History: slices T0–T8 and N1–N3

**N1–N3, 25 November.** The core was written against `importNurbs.ts` and `NurbsSurfaceMath.ts`, with property tests on random clamped curves and surfaces of degree 1 to 11, rational and not, to 1e-12 relative. The four modules were then made to read it. At N3, the gate was put in place.

**T0, 25 November: three tessellators measured.** The display path, the Boolean's gateway and the old mesh-soup converter were run on every face of the NIST suite. Findings:

- The converter cut cylindrical walls into 36 times the display's triangles, with no gain in accuracy.
- Each pair of tessellators disagreed about the rim of almost every curved face.
- No tessellator was finer than the others on every face kind.

**T1, 25 November: one dispatch for the drawing.** The viewport's fill and `faceFillTriangles` had each held a copy of the per-kind dispatch. Both were moved onto `FaceTessellator.ts`, with bit-identical output.

**T2′, 27 November: the Boolean's samplers became the core.** Reading the gateway showed that its samplers did more than the display's:

- they share rim samples between faces;
- they trim holes in `(u, v)`;
- they give each curved triangle its own plane.

So the unification ran the other way: the gateway's samplers moved out, unchanged, and the gateway (2,948 → 425 lines) kept only what is the Boolean's own. The output of every call the test suite made was hashed and found identical.

**T3, 27 November: the mesh soup from the core.** `halfEdgeToMeshGL` emits from the core under `meshRule`. It has fewer triangles on curved walls, within the same sag and area budgets. The reverse direction moved to `MeshGLRebuild.ts`.

**T4, 27 November: the viewport's grid fill from the core.** `trimmed-rail`, `trimmed-patch`, `host-patch` faces and holed curved walls are drawn from the core. The old converter's own grid emitters were removed (about 3,400 lines), and so was the limitation that they fell back without saying so.

**T5–T7 in part, 19 December: the drawing closed.** The owner ruled the drawing's T-junctions (finding 3) a correctness issue to fix before a host sees it. Instead of moving each strip onto the core (T5 as written), a mesh with a grid-kind or trimmed face now has every face but its unholed ruled strips drawn from the core, so planar and NURBS faces read the same rim samples as their trimmed neighbors, and every curved edge is inked along those samples (T7). The ruled strips stay on the display path, which draws their curvature ramp and rulings; their rails already agreed. The flat fill, still used for meshes with no such face, took the core's planar steps: straight runs taken out before ear clipping (`earcut`) and fanned back, every ring point kept, and a triangle edge split at ring points lying on it, which closed the last 4 open points (FTC 09, two holes of a plate along one line). The drawing now leaves 0 open rim points on all 11 NIST parts, held by `ViewportFill.closedRims.test.ts` on four of them. Left: T5's `displayRule` and the twisted `ruled-chain` in the core, T6 for meshes with no curved face, and T8.

**T5–T8, 19–21 December: one tessellator.** Started the same day as the fix above. Ten slices, each one pull request with NIST contact sheets before and after:

- Every mesh is drawn from the core once its lazy chunk loads, a flat one too (T6). A flat face among flat faces is drawn from its corners.
- The drawing is incremental. The fill is kept while the mesh's change journal reads no write, an edit redraws only the faces it reached, and the per-face sampling is replayed when its inputs are unchanged. An edit on CTC 02 went from 1.4 s to about 0.16 s; the 50,000-face façade is at parity with the old path.
- Ruled strips are drawn by the core with their column-by-row layout, smooth normals and curvature ramp (T5): 868 of 868 NIST strips are identical to float precision.
- The twisted `ruled-chain` face is drawn by the core. The Boolean still refuses it, and `MeshBoolean` cuts it into strips first, as before.
- `faceFillTriangles` reads the core (T8), so highlights, face area, queries and the other readers get the triangles the viewport draws. Before the chunk loads, a flat face has its flat fill and a curved face none.
- The second path was deleted: `surfaceStrip` and the strip tessellators for tangent developables, rational bicubic Bézier patches and bicubic NURBS. Before the chunk loads, the pick on those kinds samples the grid surface itself.

Kept on purpose: `flatFill` (the fill before the chunk loads, and a holed strip whose holes would not trim) and `tessellateRuledFace`, which the curved-face pick reads for its host strip. T8's gate test (one per-kind dispatch in `src`, like N3's) was not added: `faceRoute` is the dispatch the drawing and the fill read, but the pick's fallbacks still switch on face kind. The drawing leaves 0 open rim points on all 11 NIST parts, with triangle counts unchanged by the deletion.

## 7. Not in this plan

- Which Boolean engine answers: ADR-118 keeps the exact engine first, with the triangle Boolean as its fallback.
- New face kinds: ADR-134 recognizes cylinders and cones on the existing kinds.
- How a host draws: the drawing contract (`kernelTessellation`) keeps its shape. T5–T8 change which triangles fill it, not its fields.

## 8. Risks

- **Moved triangles move results.** The soup feeds volume checks, composition and `writeStl`, and the Boolean's triangles feed its re-fit. T5–T8 change only the drawing and `faceFillTriangles`' readers, and leave `booleanRule` and `meshRule` alone. Face area is the one reading with a stored tolerance, and T8 is measured against it.
- **First paint.** The core is larger than the display strips and holds Boolean-only parts (the band the degeneracy floors read). The display emitter must import only the samplers it needs, so that the first-paint chunk stays within its budget. If it cannot, T5 stops and says so here.
- **Bits.** ADR-304 asks for the same bits from the same input. Moving an evaluator onto the core can change the order of operations. Each N6 move is therefore measured alone, and a moved copy keeps its order where a recorded result depends on it.
