import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { arcFromThreePoints } from '../math/ArcMath';
import { normalizeArcBasis } from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import { tessellateFaceBoundaryAllLoops } from './EdgeTessellation';
import { threadEveryWire } from './VertexRing.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

/**
 * Arc composition integration suite — exercises the full call graph
 * (kernel `make*Edge*WithCrossings` → topology mutation → bounded
 * face-loop walkers → render-tessellation) on multi-primitive arc
 * scenes. Per-primitive math is covered by `ArcMath.test.ts` and
 * `MakeArcEdge.crossings.test.ts`; this file pins the COMPOSITION
 * paths that those unit tests miss.
 *
 * The motivating regressions:
 *  - Two
 *    crossing arcs froze the browser tab because the renderer's
 *    `tessellateFaceBoundaryAllLoops` walked an unbounded face-
 *    boundary loop after a transient corruption during the
 *    arc-arc crossing partition. Per-primitive `intersectArcArc`
 *    was green.
 *  - Drawing a line that crosses
 *    an existing arc silently dropped the middle line sub-segment.
 *    Per-primitive `intersectLineArc` and `splitEdgesBySegment`
 *    were green; the missing piece was the `makeFaceEdge` curved-
 *    wire fallback returning the just-materialized sub-arc instead
 *    of building a parallel-line digon. Fixed by the `allowDigon`
 *    parameter + `makeDigonLineEdge` helper, mirrored on the
 *    existing `makeArcEdge` / `makeDigonArcEdge` pattern.
 *
 * Discipline: every test pins a specific composition path that
 * could surface a real bug; corrupted-state tests guard the
 * non-validator callers (`getFaceHalfEdges` / `getFaceVertices`)
 * that the renderer hits per-frame.
 */
describe('Arc composition integration', () => {
    // ── Scenario 1 — arc-arc crossing → lens digon face emerges. ────
    // Pins a regression: the render-time bounded-walker contract on
    // a face that was the live trigger when the tab freeze surfaced.
    describe('arc-arc crossing → lens digon face', () => {
        it('two semicircles whose circles cross at 2 points form a lens face with the right topology', () => {
            const mesh = new HalfEdgeMesh();

            // Arc A — upper semicircle of unit circle at origin.
            const arcA = arcFromThreePoints(
                new Vector3(-1, 0, 0),
                new Vector3(0, 1, 0),
                new Vector3(1, 0, 0),
            );
            const vA_left = mesh.addVertex(new Vector3(-1, 0, 0));
            const vA_right = mesh.addVertex(new Vector3(1, 0, 0));
            mesh.makeArcEdgeWithCrossings(vA_left, vA_right, arcA, true);

            // Arc B — lower semicircle of unit circle at (0, 1.5, 0).
            const arcB = arcFromThreePoints(
                new Vector3(-1, 1.5, 0),
                new Vector3(0, 0.5, 0),
                new Vector3(1, 1.5, 0),
            );
            const vB_left = mesh.addVertex(new Vector3(-1, 1.5, 0));
            const vB_right = mesh.addVertex(new Vector3(1, 1.5, 0));
            mesh.makeArcEdgeWithCrossings(vB_left, vB_right, arcB, true);

            // The two circles intersect at (±0.661..., 0.75, 0) — both
            // arcs are split into 3 sub-arcs each, so the lens face is
            // bounded by the middle sub-arc of each.
            expect(mesh.vertices.size).toBe(6);
            expect(mesh.halfEdges.size).toBe(12);
            expect(mesh.faces.size).toBe(1);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('lens face: bounded face-loop walkers terminate within mesh.halfEdges.size + 1 steps (sentinel)', () => {
            const mesh = new HalfEdgeMesh();
            const arcA = arcFromThreePoints(
                new Vector3(-1, 0, 0),
                new Vector3(0, 1, 0),
                new Vector3(1, 0, 0),
            );
            const vA_left = mesh.addVertex(new Vector3(-1, 0, 0));
            const vA_right = mesh.addVertex(new Vector3(1, 0, 0));
            mesh.makeArcEdgeWithCrossings(vA_left, vA_right, arcA, true);
            const arcB = arcFromThreePoints(
                new Vector3(-1, 1.5, 0),
                new Vector3(0, 0.5, 0),
                new Vector3(1, 1.5, 0),
            );
            const vB_left = mesh.addVertex(new Vector3(-1, 1.5, 0));
            const vB_right = mesh.addVertex(new Vector3(1, 1.5, 0));
            mesh.makeArcEdgeWithCrossings(vB_left, vB_right, arcB, true);

            const warnings: string[] = [];
            mesh.onWarning = (msg) => warnings.push(msg);

            const lensFace = [...mesh.faces.values()][0];

            // Both walks must terminate with the well-formed loop and
            // emit zero warnings — the lens is a digon (2 edges) but the
            // walkers correctly bound by `halfEdges.size + 1` either
            // way. This is the no-corruption baseline that the tab-freeze
            // mitigation must NOT break (no false-positive warnings).
            const start = Date.now();
            const heEdges = mesh.getFaceHalfEdges(lensFace, 'outer');
            const heVerts = mesh.getFaceVertices(lensFace, 'outer');
            const elapsed = Date.now() - start;

            expect(elapsed).toBeLessThan(1000);
            expect(heEdges.length).toBe(2); // digon outer loop
            expect(heVerts.length).toBe(2);
            expect(warnings).toEqual([]);
        });

        it('lens face: render-path tessellation produces ≥ 2 boundary points per arc edge', () => {
            const mesh = new HalfEdgeMesh();
            const arcA = arcFromThreePoints(
                new Vector3(-1, 0, 0),
                new Vector3(0, 1, 0),
                new Vector3(1, 0, 0),
            );
            const vA_left = mesh.addVertex(new Vector3(-1, 0, 0));
            const vA_right = mesh.addVertex(new Vector3(1, 0, 0));
            mesh.makeArcEdgeWithCrossings(vA_left, vA_right, arcA, true);
            const arcB = arcFromThreePoints(
                new Vector3(-1, 1.5, 0),
                new Vector3(0, 0.5, 0),
                new Vector3(1, 1.5, 0),
            );
            const vB_left = mesh.addVertex(new Vector3(-1, 1.5, 0));
            const vB_right = mesh.addVertex(new Vector3(1, 1.5, 0));
            mesh.makeArcEdgeWithCrossings(vB_left, vB_right, arcB, true);

            const lensFace = [...mesh.faces.values()][0];
            const tess = tessellateFaceBoundaryAllLoops(mesh, lensFace);

            // 2 arc edges × ≥ 2 boundary points each. Real values come
            // out around 8 per arc; the contract is "the renderer sees
            // dense enough sampling to draw curves, not chords".
            expect(tess.outer.points.length).toBeGreaterThanOrEqual(4);
            expect(tess.innerLoops.length).toBe(0);
        });
    });

    // ── Scenario 2 — line crosses existing arc → 3 segments. ──
    // Pins a regression. Was `it.fails` while the bug was open;
    // flipped to `it(...)` in the same commit that landed the fix
    // (`makeFaceEdge` `allowDigon` parameter + `makeDigonLineEdge`
    // helper; chain-builder in `makeFaceEdgeWithCrossings` opts in).
    // Companion to `ArcLineCrossing.test.ts` — this one pins
    // the renderer-facing reader contract; the ArcLineCrossing file pins the
    // kernel-API contract.
    describe('arc-line composition where line is drawn AFTER arc', () => {
        it(
            'line crossing existing arc preserves all 3 line sub-segments',
            () => {
                const mesh = new HalfEdgeMesh();
                // Step 1 — author the arc (upper unit semicircle).
                const arc = arcFromThreePoints(
                    new Vector3(-1, 0, 0),
                    new Vector3(0, 1, 0),
                    new Vector3(1, 0, 0),
                );
                const aA = mesh.addVertex(new Vector3(-1, 0, 0));
                const aB = mesh.addVertex(new Vector3(1, 0, 0));
                mesh.makeArcEdge(aA, aB, arc, false, false);

                // Step 2 — author the horizontal line at y=0.5 from
                // (-2, 0.5, 0) to (2, 0.5, 0). It crosses the arc at
                // (±√0.75, 0.5, 0) ≈ (±0.866, 0.5, 0).
                const lA = mesh.addVertex(new Vector3(-2, 0.5, 0));
                const lB = mesh.addVertex(new Vector3(2, 0.5, 0));
                sketchDrawSegment(mesh, lA, lB);

                // Expected topology — same as the reverse direction
                // already covered by MakeArcEdge.crossings:
                //   6 vertices (2 arc + 2 line + 2 crossings)
                //   12 half-edges (3 arc sub-arcs + 3 line sub-segments
                //                  × 2 for twins)
                //   1 face (the digon between middle arc sub-segment
                //           and middle line sub-segment)
                expect(mesh.vertices.size).toBe(6);
                expect(mesh.halfEdges.size).toBe(12);
                expect(mesh.faces.size).toBe(1);
            },
        );

        // Pinning coverage — reconstructed from the mesh JSON in an
        // auto-filed bug report (from the topology watchdog,
        // 2026-05-21). Geometric shape:
        // a long arc (sweep ≈ 3.98 rad ≈ 228°) with two crossings
        // near its endpoints, so the middle sub-arc swings the LONG
        // way around (≈ 2.67 rad). The test covers the short-
        // middle-sub-arc case; this case covers the long-middle.
        //
        // Pure-kernel reproduction of the reported geometry PASSES
        // with the fix in place — 12 half-edges + 1 digon face.
        // The report nevertheless showed 10 half-edges + 0 faces in
        // production, so the in-session trigger lives outside this
        // call (likely snap or post-split state in the
        // line tool's `getOrCreateVertex` path, neither of which is
        // exercised here). Keeping the test as pinning coverage —
        // it locks in the digon-formation behavior for long-middle
        // sub-arcs so a future regression on the kernel path
        // surfaces immediately.
        it('line crossing a long arc near both endpoints forms a digon on the long-way middle sub-arc (pinning)', () => {
            const mesh = new HalfEdgeMesh();
            // Arc parameters captured from the mesh JSON in the bug
            // report. Sweep ≈ 3.98 rad. Plane: Z=0,
            // normal=−Z (the host's ground-plane convention).
            const arc = normalizeArcBasis({
                type: 'arc',
                center: new Vector3(0.4774336339737059, -0.9096711159893012, 0),
                normal: new Vector3(0, 0, -1),
                radius: 2.792490729746868,
                startAngle: 0,
                sweepAngle: 3.982377861100862,
                refAxis: new Vector3(-0.9300235996381103, -0.36749980151854794, 0),
            });
            const aA = mesh.addVertex(new Vector3(-2.1196486464615294, -1.9359109049136602, 0));
            const aB = mesh.addVertex(new Vector3(2.9740428255663085, -2.1606495411340063, 0));
            // Use the same call path the in-app arc tool uses
            // (`makeArcEdgeWithCrossings` with allowDigon=true) — the
            // direct `makeArcEdge` path is a tool-internal shortcut
            // we don't otherwise expose.
            mesh.makeArcEdgeWithCrossings(aA, aB, arc, true);

            // Line crossing the arc at two points — endpoints from
            // the same user mesh JSON.
            const lA = mesh.addVertex(new Vector3(-4.2926550488948205, 1.053284673768955, 0));
            const lB = mesh.addVertex(new Vector3(5.248458454567873, -1.509890105825125, 0));
            sketchDrawSegment(mesh, lA, lB);

            // Same shape as Scenario 2's expectation: 6 vertices, 12
            // half-edges (3 arc sub-arcs + 3 line sub-segments × 2),
            // 1 digon face. Pre-fix, the middle line sub-segment
            // dropped and we got 10 half-edges / 0 faces — the
            // exact signature in the bug report.
            expect(mesh.vertices.size).toBe(6);
            expect(mesh.halfEdges.size).toBe(12);
            expect(mesh.faces.size).toBe(1);
        });
    });

    // ── Scenario 3 — line endpoint ON arc (snap scenario). ──────────
    // User-snap: the line tool snaps its start to an existing arc
    // endpoint vertex. Crossings detection should NOT double-count
    // the shared endpoint as an intersection.
    describe('arc-line composition with shared endpoint', () => {
        it('line starting at an existing arc-endpoint vertex and crossing the arc once produces no orphan half-edges', () => {
            const mesh = new HalfEdgeMesh();
            // Arc: upper semicircle of unit circle at origin.
            const arc = arcFromThreePoints(
                new Vector3(-1, 0, 0),
                new Vector3(0, 1, 0),
                new Vector3(1, 0, 0),
            );
            const aA = mesh.addVertex(new Vector3(-1, 0, 0));
            const aB = mesh.addVertex(new Vector3(1, 0, 0));
            mesh.makeArcEdge(aA, aB, arc, false, false);

            // Line: reuse the arc's left endpoint vertex `aA` as the
            // line's start (the user-snap path). Endpoint at (2,0.5,0)
            // lies outside the arc; the line crosses the arc once at
            // ~ (0.6, 0.5, 0). The shared start should NOT be counted
            // as a crossing.
            const lEnd = mesh.addVertex(new Vector3(2, 0.5, 0));
            const segments = sketchDrawSegment(mesh, aA, lEnd);

            // Two line sub-segments: aA → crossing, crossing → lEnd.
            // The arc itself is split into 2 sub-arcs at the crossing.
            expect(segments.length).toBe(2);
            // Vertices: 2 arc endpoints + 1 line endpoint + 1 crossing.
            expect(mesh.vertices.size).toBe(4);
            // Validator must report a consistent topology — no orphan
            // half-edges, no unreferenced vertices. The headline
            // contract for this scenario: the shared-endpoint snap
            // is not silently mis-counted as a crossing, and the
            // resulting mesh stays validator-clean even with no face
            // (wire-on-wire bridges only).
            const errors = validateMesh(mesh);
            expect(errors).toEqual([]);
            // Sanity: every half-edge has a twin and a non-null vertex.
            for (const he of mesh.halfEdges.values()) {
                expect(he.twin).not.toBeNull();
                expect(he.vertex).not.toBeNull();
            }
        });
    });

    // ── Scenario 4 — coplanar arcs with opposite normals. ───────────
    // Two arcs lying in the same plane but authored with
    // opposite-direction normals (`arc1.normal · arc2.normal ≈ -1`)
    // must produce the same lens topology as matched-normal arcs of
    // the same physical curves. Closed by the representation-preserving
    // rewrite in `intersectArcArc` (negate arc2's normal AND sweep
    // when `rawDot < 0`, so the coplanar math runs in arc1's frame).
    //
    // The original `it.fails` form of this test constructed arcs via
    // `normalizeArcBasis` with a (normal, refAxis, sweep) combination
    // that — under the kernel's parameterization rule
    // `P(t) = center + r·(cos(angle)·refAxis + sin(angle)·(normal × refAxis))`
    // — traced the OPPOSITE physical sides from the matched baseline,
    // so the arcs never met. The test author conflated "opposite
    // normal" with "same physical curve, opposite frame label". After
    // the investigation showed the previous arcs didn't actually
    // cross, the construction here is corrected to author arc A and
    // arc B with the (normal, refAxis, sweep) combos that DO trace
    // the matched-baseline's physical sides — preserving the
    // opposite-normal property the test was meant to pin.
    describe('arc-arc composition with opposite normals', () => {
        it(
            'two coplanar arcs with opposite normals still produce the lens face',
            () => {
                const mesh = new HalfEdgeMesh();
                // Arc A — upper unit semicircle of unit circle at
                // origin (apex (0, 1, 0)). Authored with normal +Z,
                // refAxis +X, sweep +π:
                //   binormal = +Z × +X = +Y
                //   apex at t=0.5 = (cos(π/2)·X + sin(π/2)·Y) = +Y
                //   → world (0, 1, 0). UPPER. ✓
                const arcA = normalizeArcBasis({
                    type: 'arc',
                    center: new Vector3(0, 0, 0),
                    normal: new Vector3(0, 0, 1),
                    radius: 1,
                    startAngle: 0,
                    sweepAngle: Math.PI,
                    refAxis: new Vector3(1, 0, 0),
                });
                // Arc B — lower semicircle of unit circle at
                // (0, 1.5, 0) (apex (0, 0.5, 0)). Authored with
                // normal -Z, refAxis +X, sweep +π:
                //   binormal = -Z × +X = -Y
                //   apex at t=0.5 = cos(π/2)·X + sin(π/2)·(-Y) = -Y
                //   → world (0, 1.5, 0) + (0, -1, 0) = (0, 0.5, 0).
                //   LOWER. ✓
                // arcA.normal · arcB.normal = -1 (the opposite-normal
                // property under test).
                const arcB = normalizeArcBasis({
                    type: 'arc',
                    center: new Vector3(0, 1.5, 0),
                    normal: new Vector3(0, 0, -1),
                    radius: 1,
                    startAngle: 0,
                    sweepAngle: Math.PI,
                    refAxis: new Vector3(1, 0, 0),
                });

                // Authoring contract: the arcs DO have antiparallel
                // normals (the property under test).
                expect(arcA.normal.dot(arcB.normal)).toBeCloseTo(-1, 10);

                const vA_left = mesh.addVertex(new Vector3(-1, 0, 0));
                const vA_right = mesh.addVertex(new Vector3(1, 0, 0));
                // Endpoint convention: makeArcEdgeWithCrossings expects
                // v1 at the arc's t=0 endpoint and v2 at t=1. arcA has
                // refAxis=+X, so t=0 = (+1, 0, 0) and t=1 = (-1, 0, 0).
                mesh.makeArcEdgeWithCrossings(vA_right, vA_left, arcA, true);

                const vB_left = mesh.addVertex(new Vector3(-1, 1.5, 0));
                const vB_right = mesh.addVertex(new Vector3(1, 1.5, 0));
                // arcB also has refAxis=+X, so t=0 = (1, 1.5, 0) and
                // t=1 = (-1, 1.5, 0).
                mesh.makeArcEdgeWithCrossings(vB_right, vB_left, arcB, true);

                // Expected lens topology — same as the matched-normal
                // baseline (6 verts, 12 half-edges, 1 face) since the
                // physical curves are identical, only the authoring
                // basis differs.
                expect(mesh.vertices.size).toBe(6);
                expect(mesh.halfEdges.size).toBe(12);
                expect(mesh.faces.size).toBe(1);
                expect(validateMesh(mesh)).toEqual([]);
            },
        );
    });

    // ── Scenario 5 — tessellation safety on transiently broken faces.
    // Pins the contract (`getFaceHalfEdges` is bounded) on a
    // real lens face from arc-arc crossings — the exact production
    // surface where the tab freeze surfaced. Manually sabotage the `.next` chain
    // to simulate a mid-mutation broken state and assert the walker
    // bails cleanly with a warning instead of hanging.
    describe('lens-face walkers tolerate transient .next-chain corruption', () => {
        it('sabotaging a lens-face .next chain does not hang getFaceHalfEdges (reported typed)', () => {
            const mesh = new HalfEdgeMesh();
            const arcA = arcFromThreePoints(
                new Vector3(-1, 0, 0),
                new Vector3(0, 1, 0),
                new Vector3(1, 0, 0),
            );
            const vA_left = mesh.addVertex(new Vector3(-1, 0, 0));
            const vA_right = mesh.addVertex(new Vector3(1, 0, 0));
            mesh.makeArcEdgeWithCrossings(vA_left, vA_right, arcA, true);
            const arcB = arcFromThreePoints(
                new Vector3(-1, 1.5, 0),
                new Vector3(0, 0.5, 0),
                new Vector3(1, 1.5, 0),
            );
            const vB_left = mesh.addVertex(new Vector3(-1, 1.5, 0));
            const vB_right = mesh.addVertex(new Vector3(1, 1.5, 0));
            mesh.makeArcEdgeWithCrossings(vB_left, vB_right, arcB, true);

            threadEveryWire(mesh); // ADR-109 phase 4: the free sub-arcs threaded, as the sabotage expects
            const warnings: string[] = [];
            mesh.onWarning = (msg) => warnings.push(msg);

            const lensFace = [...mesh.faces.values()][0];
            const lensStart = lensFace.outerLoop!;
            const lensSecond = lensStart.next!;
            // Pick a foreign half-edge whose chain will never return
            // to lensStart — any half-edge on a different "side" of
            // the digon (the wire side) works. Both half-edges of
            // every arc sub-arc that ISN'T part of the lens loop
            // qualify.
            const foreign = [...mesh.halfEdges.values()].find(
                (he) => he !== lensStart && he !== lensSecond && he !== lensStart.twin && he !== lensSecond.twin && he !== lensStart.next?.next,
            )!;
            const originalNext = lensSecond.next;
            lensSecond.next = foreign;

            try {
                const start = Date.now();
                // Bounded by halfEdges.size + 1 (=13 here) — completes
                // in microseconds. The walker must NOT hang, and now
                // it reports the loop instead of returning part of it.
                expect(() => mesh.getFaceHalfEdges(lensFace, 'outer')).toThrow(/getFaceHalfEdges.*is broken/);
                expect(Date.now() - start).toBeLessThan(1000);
            } finally {
                // Restore so vitest's post-test mesh checks don't
                // trip on the sabotaged state.
                lensSecond.next = originalNext;
            }
        });
    });
});
