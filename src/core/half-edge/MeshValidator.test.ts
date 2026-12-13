/**
 * Tests for the ruled-face well-formedness rules added to
 * `validateMesh` (ADR-002).
 *
 * Each test builds a valid mesh containing a ruled face via
 * `extrudeFace`, asserts the mesh validates clean, then corrupts one
 * invariant at a time and asserts the corruption is caught. The goal is
 * that the validator behaves as a safety net for the ruled-surface
 * constructors (`extrudeFace`, future loft/taper) and catches
 * construction bugs that would otherwise silently render or serialize.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { isRuledSurface } from './FaceSurface';
import { validateMesh } from './MeshValidator';
import { classifyRuling } from '../analysis/RulingClassifier';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { rewriteEdgeCurve } from './EdgeCurveCopy';
import { setEdgeCurve } from './RadialRingCore';

/**
 * Half-disk digon (chord + semicircle) extruded straight up by 1 unit.
 * Produces a mesh with:
 *   - base digon face (planar)
 *   - top digon face (planar, translated copy of base)
 *   - one ruled side face (cylindrical half-barrel from the arc)
 *   - one planar side face (rectangle from the chord)
 */
function makeExtrudedHalfDisk(distance = 1, scale?: number) {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
    const v2 = mesh.addVertex(new Vector3(1, 0, 0));
    mesh.makeFaceEdge(v1, v2);
    const arc: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle: Math.PI,
        sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    mesh.makeArcEdge(v1, v2, arc, false, true);
    let digonFace: Face | null = null;
    for (const f of mesh.faces.values()) {
        if (mesh.getFaceHalfEdges(f).length === 2) {
            digonFace = f;
            break;
        }
    }
    if (!digonFace) throw new Error('test setup: digon face not formed');
    mesh.extrudeFace(digonFace, distance, undefined, scale);
    return mesh;
}

function findRuledFace(mesh: HalfEdgeMesh): Face {
    for (const f of mesh.faces.values()) {
        if (isRuledSurface(f.surface)) return f;
    }
    throw new Error('no ruled face in mesh');
}

describe('MeshValidator — ruled face rules (ADR-002)', () => {
    it('passes on a well-formed parallel ruled face (extruded half-disk)', () => {
        const mesh = makeExtrudedHalfDisk(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('passes on a well-formed converging ruled face (tapered half-disk)', () => {
        const mesh = makeExtrudedHalfDisk(2, 0.5);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('catches railA === railB', () => {
        const mesh = makeExtrudedHalfDisk(1);
        const face = findRuledFace(mesh);
        if (face.surface?.kind !== 'ruled') throw new Error('unreachable');
        face.surface = { ...face.surface, railB: face.surface.railA };

        const errors = validateMesh(mesh);
        expect(errors.some(e => /railA === railB/.test(e))).toBe(true);
    });

    it('catches rail half-edge belonging to a different face', () => {
        const mesh = makeExtrudedHalfDisk(1);
        const ruled = findRuledFace(mesh);
        if (ruled.surface?.kind !== 'ruled') throw new Error('unreachable');

        // Pick a half-edge on some OTHER face as the corrupted railA.
        let otherHe = null;
        for (const h of mesh.halfEdges.values()) {
            if (h.face && h.face !== ruled) {
                otherHe = h;
                break;
            }
        }
        if (!otherHe) throw new Error('test setup: no other face found');
        ruled.surface = { ...ruled.surface, railA: otherHe };

        const errors = validateMesh(mesh);
        expect(errors.some(e => /railA .* has face=/.test(e))).toBe(true);
    });

    it('catches rail not on the boundary loop (points at a valid but unrelated edge of same face is impossible — simulate via detach)', () => {
        // Simulating "not on loop" cleanly requires pointing railA at a
        // half-edge that isn't linked in. We do that by clearing
        // face.outerLoop so the boundary walk doesn't visit railA.
        const mesh = makeExtrudedHalfDisk(1);
        const ruled = findRuledFace(mesh);
        if (ruled.surface?.kind !== 'ruled') throw new Error('unreachable');
        // Reroot the face at a non-rail half-edge and simultaneously
        // rewrite its loop to bypass railA. Simpler: set railA to a
        // half-edge that exists in the mesh but is not on this loop.
        let foreignHe = null;
        for (const h of mesh.halfEdges.values()) {
            if (h.face === ruled) continue;
            if (h.face === null) continue;
            // Pretend it belongs to this face (also rewire h.face so
            // the rail-membership check gets past step 7a).
            foreignHe = h;
            break;
        }
        if (!foreignHe) throw new Error('test setup');
        // Force .face === ruled so 7a passes, but don't splice into
        // the loop — 7b's loop walk won't find it.
        foreignHe.face = ruled;
        ruled.surface = { ...ruled.surface, railA: foreignHe };

        const errors = validateMesh(mesh);
        expect(errors.some(e => /railA .* not on boundary loop/.test(e))).toBe(true);
    });

    it('corrupted parallel rail geometry reclassifies to general (no tag mismatch possible)', () => {
        const mesh = makeExtrudedHalfDisk(1);
        const ruled = findRuledFace(mesh);
        if (ruled.surface?.kind !== 'ruled') throw new Error('unreachable');

        // Corrupt the top arc: shift its center so railB no longer
        // traces a rigid translation of railA. With derived classification,
        // this face simply reclassifies as 'general' — no invariant
        // violation because there's no stored tag to contradict.
        const topEdge = ruled.surface.railB;
        if (topEdge.curve?.type !== 'arc') {
            throw new Error('test setup: expected railB to be an arc edge');
        }
        setEdgeCurve(topEdge, { ...topEdge.curve, center: topEdge.curve.center.clone().add(new Vector3(0.5, 0, 0)) });

        // The mesh is still topologically valid even though the surface
        // geometry changed — the ruling classification just shifts.
        const errors = validateMesh(mesh);
        expect(errors.filter(e => /parallel.*invariant violated/.test(e))).toEqual([]);
    });

    it('corrupted converging rail geometry reclassifies to general (no tag mismatch possible)', () => {
        const mesh = makeExtrudedHalfDisk(2, 0.5);
        const ruled = findRuledFace(mesh);
        if (ruled.surface?.kind !== 'ruled') throw new Error('unreachable');

        // Shrink the top arc's radius by an additional factor. With
        // derived classification, the face reclassifies as 'general'.
        const topEdge = ruled.surface.railB;
        if (topEdge.curve?.type !== 'arc') {
            throw new Error('test setup: expected railB to be an arc edge');
        }
        rewriteEdgeCurve<ArcCurve>(topEdge, (c) => { c.radius = 0.25; });

        const errors = validateMesh(mesh);
        expect(errors.filter(e => /converging.*invariant violated/.test(e))).toEqual([]);
    });

    it('rule 7c has independent teeth: catches drift hidden BETWEEN the classifier sample points', () => {
        // 2026-07-25 review — the tautology fix. `classifyRuling`
        // samples at u = i/4 (N=5); pre-fix, rule 7c re-tested the SAME
        // invariant on the SAME grid at the SAME tolerance, so any face
        // that classified 'parallel' passed 7c by construction. The
        // validator now samples at the classifier intervals' MIDPOINTS
        // (1/8, 3/8, 5/8, 7/8, plus the {0, 1/2, 1} anchors), so a rail
        // pair that matches at the classifier's samples but drifts
        // between them must trip.
        //
        // Fixture: replace both rails of the extruded half-disk's ruled
        // face with degree-5 `bezier-general` curves. Affine control
        // spacing makes each rail evaluate as a straight parameter line;
        // railB additionally carries a z-wiggle whose Bernstein
        // coefficients encode the quintic
        //   p(t) = t (t−1/4) (t−1/2) (t−3/4) (t−1)
        // — EXACTLY zero at the classifier's five sample parameters,
        // ±3.2e-3·λ at the validator's midpoints.
        const WIGGLE_BERNSTEIN = [0, 3 / 160, -13 / 320, 13 / 320, -3 / 160, 0];
        const AMP = 0.05; // midpoint drift ≈ 1.6e-4, far above the 1e-6 tol
        const affineBezier = (from: Vector3, to: Vector3, wiggleAmp: number) => ({
            type: 'bezier-general' as const,
            controls: WIGGLE_BERNSTEIN.map((c, j) => {
                const t = j / 5;
                return new Vector3(
                    from.x + t * (to.x - from.x),
                    from.y + t * (to.y - from.y),
                    from.z + t * (to.z - from.z) + wiggleAmp * c,
                );
            }),
        });

        const buildFixture = (wiggleAmp: number) => {
            const mesh = makeExtrudedHalfDisk(1);
            const ruled = findRuledFace(mesh);
            if (ruled.surface?.kind !== 'ruled') throw new Error('unreachable');
            const { railA, railB } = ruled.surface;
            const aFrom = railA.twin!.vertex.position;
            const aTo = railA.vertex.position;
            const bFrom = railB.twin!.vertex.position;
            const bTo = railB.vertex.position;
            const bezA = affineBezier(aFrom, aTo, 0);
            const bezB = affineBezier(bFrom, bTo, wiggleAmp);
            railA.curve = bezA;
            railA.twin!.curve = bezA;
            railB.curve = bezB;
            railB.twin!.curve = bezB;
            return { mesh, ruled };
        };

        // Control: with zero wiggle the straight-parameter bezier rails
        // form an honest parallel ruled face — clean under BOTH the
        // classifier and rule 7 (the bezier swap itself is not what trips
        // the rule). Straight rails lay the wall on the half-disk's flat
        // side, which rules 36 and 20 read as two coincident faces folded
        // together; that is the fixture's shape, not rule 7's business.
        const clean = buildFixture(0);
        expect(classifyRuling(clean.ruled)).toBe('parallel');
        expect(validateMesh(clean.mesh, undefined, { checkCoincidentFaces: false, checkCoplanarFold: false })).toEqual([]);

        // The wiggled fixture still FOOLS the classifier ('parallel' —
        // its five samples all sit on the polynomial's roots) ...
        const wiggled = buildFixture(AMP);
        expect(classifyRuling(wiggled.ruled)).toBe('parallel');

        // ... but rule 7c's midpoint samples now catch the drift.
        const errors = validateMesh(wiggled.mesh);
        expect(errors.some(e => /ruled\(parallel\) invariant violated/.test(e))).toBe(true);
    });

    it('catches curved non-rail boundary edge (ruling that is not straight)', () => {
        const mesh = makeExtrudedHalfDisk(1);
        const ruled = findRuledFace(mesh);
        if (ruled.surface?.kind !== 'ruled') throw new Error('unreachable');

        // Find a non-rail half-edge on the boundary loop and force a
        // curve on it. Rulings must be straight.
        const railA = ruled.surface.railA;
        const railB = ruled.surface.railB;
        let h = ruled.outerLoop!;
        let loopSteps = 0;
        const maxSteps = mesh.halfEdges.size;
        do {
            if (h !== railA && h !== railB) {
                h.curve = {
                    type: 'arc',
                    center: new Vector3(),
                    normal: new Vector3(0, 0, 1),
                    radius: 1,
                    startAngle: 0,
                    sweepAngle: Math.PI / 4,
                    refAxis: new Vector3(1, 0, 0),
                };
                break;
            }
            h = h.next!;
            loopSteps++;
        } while (h !== ruled.outerLoop && loopSteps < maxSteps);

        const errors = validateMesh(mesh);
        expect(errors.some(e => /curved non-rail edge/.test(e))).toBe(true);
    });

    it('validates ruled side + top faces of an extruded cube (ADR-003)', () => {
        // Extruded unit quad: every quad face is ruled (ADR-003).
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v4, v1);
        const base = [...mesh.faces.values()][0];
        mesh.extrudeFace(base, 1);

        expect(validateMesh(mesh)).toEqual([]);
        // ADR-003 — every quad is ruled: 4 side quads + 1 top-cap quad.
        let ruledCount = 0;
        for (const f of mesh.faces.values()) {
            if (isRuledSurface(f.surface)) ruledCount++;
        }
        expect(ruledCount).toBe(5);
    });
});

describe('MeshValidator — face-with-holes rules (ADR-006 H4)', () => {
    /**
     * Build a 10×10 outer quad with a smaller 4×4 inner rectangle
     * drawn inside. After detectFace + H2 routing, the outer face
     * has one inner loop and the inner face has its own outer loop.
     * Returns handles for the validator tests below.
     */
    function makeQuadWithHole() {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(v4, v1);
        const outerFace = [...mesh.faces.values()][0];

        const i1 = mesh.addVertex(new Vector3(3, 3, 0));
        const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(7, 3, 0));
        const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
        const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(3, 7, 0));
        mesh.makeFaceEdge(i4, i1);

        const innerFace = [...mesh.faces.values()].find(f => f !== outerFace)!;
        return { mesh, outerFace, innerFace };
    }

    it('passes on a well-formed face with one inner loop', () => {
        const { mesh, outerFace } = makeQuadWithHole();
        expect(outerFace.innerLoops.length).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('catches an inner-loop half-edge whose face points elsewhere', () => {
        const { mesh, outerFace, innerFace } = makeQuadWithHole();
        // Reassign one edge of the outer face's inner loop to the
        // inner face (a corruption — simulates a stale .face pointer
        // after a failed topology update).
        const innerLoopStart = outerFace.innerLoops[0];
        innerLoopStart.face = innerFace;

        const errors = validateMesh(mesh);
        expect(errors.some(e => /innerLoops\[0\] half-edge .* has face=/.test(e))).toBe(true);
    });

    it('catches an inner-loop winding that matches the outer (not opposite)', () => {
        // Build outer, then attach a WRONGLY-wound loop as an inner loop.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(v4, v1);
        const outerFace = [...mesh.faces.values()][0];

        // Draw inner quad — detectFace's H2 routing will create an
        // inner face AND attach a correctly-wound inner loop to outerFace.
        const i1 = mesh.addVertex(new Vector3(3, 3, 0));
        const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(7, 3, 0));
        const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(7, 7, 0));
        const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(3, 7, 0));
        mesh.makeFaceEdge(i4, i1);

        // Swap outerFace.innerLoops[0] with its twin so the inner loop
        // now has the SAME winding as outerFace's outer loop.
        const correctStart = outerFace.innerLoops[0];
        const wrongStart = correctStart.twin!;
        mesh.fillHole(outerFace, 0);
        // Force face assignment on the wrong-winding loop.
        let h = wrongStart;
        do {
            h.face = outerFace;
            h = h.next!;
        } while (h !== wrongStart);
        outerFace.innerLoops.push(wrongStart);

        const errors = validateMesh(mesh);
        expect(errors.some(e => /winding is same-direction as outer/.test(e))).toBe(true);
    });

    it('catches an inner loop that falls outside the outer loop polygon', () => {
        // Build a face with an inner loop whose sample vertex is
        // physically outside the outer polygon. We construct this
        // manually: build an outer quad, then build a separate small
        // quad OUTSIDE it, then artificially register it as an inner
        // loop of the outer. This is obvious corruption that the
        // validator should reject.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(v4, v1);
        const outerFace = [...mesh.faces.values()][0];

        // A second, disjoint quad far from the outer one.
        const f1 = mesh.addVertex(new Vector3(100, 100, 0));
        const { vertex: f2 } = mesh.makeEdgeVertex(f1, new Vector3(101, 100, 0));
        const { vertex: f3 } = mesh.makeEdgeVertex(f2, new Vector3(101, 101, 0));
        const { vertex: f4 } = mesh.makeEdgeVertex(f3, new Vector3(100, 101, 0));
        mesh.makeFaceEdge(f4, f1);
        const farFace = [...mesh.faces.values()].find(f => f !== outerFace)!;
        // Force-attach farFace's twin loop to outerFace as an inner loop.
        // (Direct mutation — bypasses the detectFace containment check
        // specifically so the validator catches it.)
        const farOuterStart = farFace.outerLoop!;
        const farTwinStart = farOuterStart.twin!;
        let h = farTwinStart;
        do {
            h.face = outerFace;
            h = h.next!;
        } while (h !== farTwinStart);
        outerFace.innerLoops.push(farTwinStart);

        const errors = validateMesh(mesh);
        expect(errors.some(e => /falls outside outer loop/.test(e))).toBe(true);
    });

    it('catches a broken inner loop (null .next mid-walk)', () => {
        const { mesh, outerFace } = makeQuadWithHole();
        // Break one of the inner loop's .next pointers.
        const start = outerFace.innerLoops[0];
        start.next!.next = null;

        const errors = validateMesh(mesh);
        expect(errors.some(e => /innerLoops\[0\] broken at/.test(e))).toBe(true);
    });

    it('reports per-loop breakage independently (no error swallowing)', () => {
        // Regression: when one inner
        // loop is broken, later inner loops' own closure failures
        // used to be swallowed by a shared face-level `loopsOk` flag.
        // With per-loop status, both errors should surface.
        //
        // Build outer + two disjoint inner loops, then break both
        // with null-.next corruptions and assert the validator
        // reports BOTH loops as broken.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(20, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(20, 10, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(v4, v1);
        const outerFace = [...mesh.faces.values()][0];

        const a1 = mesh.addVertex(new Vector3(2, 2, 0));
        const { vertex: a2 } = mesh.makeEdgeVertex(a1, new Vector3(8, 2, 0));
        const { vertex: a3 } = mesh.makeEdgeVertex(a2, new Vector3(8, 8, 0));
        const { vertex: a4 } = mesh.makeEdgeVertex(a3, new Vector3(2, 8, 0));
        mesh.makeFaceEdge(a4, a1);

        const b1 = mesh.addVertex(new Vector3(12, 2, 0));
        const { vertex: b2 } = mesh.makeEdgeVertex(b1, new Vector3(18, 2, 0));
        const { vertex: b3 } = mesh.makeEdgeVertex(b2, new Vector3(18, 8, 0));
        const { vertex: b4 } = mesh.makeEdgeVertex(b3, new Vector3(12, 8, 0));
        mesh.makeFaceEdge(b4, b1);

        expect(outerFace.innerLoops.length).toBe(2);

        // Break both inner loops.
        outerFace.innerLoops[0].next!.next = null;
        outerFace.innerLoops[1].next!.next = null;

        const errors = validateMesh(mesh);
        expect(errors.some(e => /innerLoops\[0\] broken at/.test(e))).toBe(true);
        expect(errors.some(e => /innerLoops\[1\] broken at/.test(e))).toBe(true);
    });

    it('catches two inner loops that cross each other', () => {
        // Build outer quad; attach two inner loops whose edges cross.
        // Easiest approach: take the same detected inner-loop topology
        // and manually mutate one edge's endpoints so it crosses the
        // other. We instead construct a direct case by building two
        // detected holes in the outer and then moving a vertex.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(20, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(20, 10, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(v4, v1);
        const outerFace = [...mesh.faces.values()][0];

        // First inner loop in the left half.
        const a1 = mesh.addVertex(new Vector3(2, 2, 0));
        const { vertex: a2 } = mesh.makeEdgeVertex(a1, new Vector3(8, 2, 0));
        const { vertex: a3 } = mesh.makeEdgeVertex(a2, new Vector3(8, 8, 0));
        const { vertex: a4 } = mesh.makeEdgeVertex(a3, new Vector3(2, 8, 0));
        mesh.makeFaceEdge(a4, a1);

        // Second inner loop in the right half — starts clean.
        const b1 = mesh.addVertex(new Vector3(12, 2, 0));
        const { vertex: b2 } = mesh.makeEdgeVertex(b1, new Vector3(18, 2, 0));
        const { vertex: b3 } = mesh.makeEdgeVertex(b2, new Vector3(18, 8, 0));
        const { vertex: b4 } = mesh.makeEdgeVertex(b3, new Vector3(12, 8, 0));
        mesh.makeFaceEdge(b4, b1);

        expect(outerFace.innerLoops.length).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);

        // Now corrupt the second inner loop: move b1 to (5, 5, 0)
        // so its edges (b4→b1 and b1→b2) now cross edges of the first.
        b1.position.set(5, 5, 0);

        const errors = validateMesh(mesh);
        expect(errors.some(e => /crosses/.test(e))).toBe(true);
    });

    // Regression for the H3-surfaced `sortEdgesAtVertex` bug: drawing
    // a line through an existing face's boundary (splitting the face
    // along the traversed span) used to leave face-loop half-edges
    // with the wrong `.face` pointer. Root cause was the relink
    // direction in `sortEdgesAtVertex` — `current.twin.next = next`
    // worked for strict 2-manifolds but threaded wire edges into
    // face loops when a wire was inserted into a vertex fan that
    // also had face-bounded edges. Fixed by flipping to
    // `next.twin.next = current` (see sortEdgesAtVertex).
    //
    // This test was originally written to ASSERT the bug exists
    // (pinning it until the fix landed). It now asserts clean
    // validation, which is the expected behavior post-fix.
    it('splitEdge→splitFace chain through a face validates clean', () => {
        const mesh = new HalfEdgeMesh();
        // Build a triangle as a single face.
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(5, 10, 0));
        mesh.makeFaceEdge(v3, v1);
        expect(validateMesh(mesh)).toEqual([]);

        // Draw a line through the triangle that crosses two of its
        // boundary edges. makeFaceEdgeWithCrossings splits each
        // crossed edge at the crossing point, then chains via
        // makeFaceEdge which triggers splitFace when both endpoints
        // land on the same (already-mutated) face.
        const vL = mesh.addVertex(new Vector3(-5, 5, 0));
        const vR = mesh.addVertex(new Vector3(15, 5, 0));
        sketchDrawSegment(mesh, vL, vR);

        // Post-fix: all face loops are well-formed; every half-edge
        // in a loop belongs to its enclosing face.
        expect(validateMesh(mesh)).toEqual([]);

        // Face count: exactly 2 — the two halves of the split
        // triangle. detectFace also fires on the wire-edge chain's
        // outgoing half-edges; a follow-up rejection rule catches
        // spurious "wire U-turn" closed loops (edge + twin both in
        // path) so no 3rd ambient face is created.
        expect(mesh.faces.size).toBe(2);
    });

    it('well-formed two-hole face still passes', () => {
        // Mirror of the prior test, pre-corruption: two disjoint holes
        // in the same outer face validate clean.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(20, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(20, 10, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(v4, v1);

        const a1 = mesh.addVertex(new Vector3(2, 2, 0));
        const { vertex: a2 } = mesh.makeEdgeVertex(a1, new Vector3(8, 2, 0));
        const { vertex: a3 } = mesh.makeEdgeVertex(a2, new Vector3(8, 8, 0));
        const { vertex: a4 } = mesh.makeEdgeVertex(a3, new Vector3(2, 8, 0));
        mesh.makeFaceEdge(a4, a1);

        const b1 = mesh.addVertex(new Vector3(12, 2, 0));
        const { vertex: b2 } = mesh.makeEdgeVertex(b1, new Vector3(18, 2, 0));
        const { vertex: b3 } = mesh.makeEdgeVertex(b2, new Vector3(18, 8, 0));
        const { vertex: b4 } = mesh.makeEdgeVertex(b3, new Vector3(12, 8, 0));
        mesh.makeFaceEdge(b4, b1);

        const outerFace = [...mesh.faces.values()][0];
        expect(outerFace.innerLoops.length).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

// =====================================================================
// ADR-007 — rule 9: interior-face sign consistency
// =====================================================================

describe('MeshValidator — ADR-007 sign consistency (rule 9)', () => {
    /**
     * Minimal 2D quad mesh — no extrude, no ruled surfaces. Good enough
     * for sign-consistency tests that just need faces with predictable
     * topology.
     */
    function makePlanarQuad(): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v4, v1);
        return mesh;
    }

    it('skips rule 9 when componentSign is undefined (clean validation)', () => {
        const mesh = makePlanarQuad();
        const face = Array.from(mesh.faces.values())[0];
        // Even with an interior-kind face, omitting componentSign should
        // not raise — isolated kernel tests shouldn't need to invent a sign.
        face.kind = 'interior';
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('rule 9 passes: interior face on a "+1" (solid) component', () => {
        const mesh = makePlanarQuad();
        const face = Array.from(mesh.faces.values())[0];
        face.kind = 'interior';
        expect(validateMesh(mesh, '+1')).toEqual([]);
    });

    it('rule 9 fails: interior face on a "-1" (void) component', () => {
        const mesh = makePlanarQuad();
        const face = Array.from(mesh.faces.values())[0];
        face.kind = 'interior';
        const errors = validateMesh(mesh, '-1');
        expect(errors.some(e => /kind='interior'.*not permitted.*void/.test(e))).toBe(true);
    });

    it('rule 9 passes: exterior face on a "-1" component (only interior is restricted)', () => {
        const mesh = makePlanarQuad();
        const face = Array.from(mesh.faces.values())[0];
        face.kind = 'exterior';
        expect(validateMesh(mesh, '-1')).toEqual([]);
    });

    it('rule 9 passes: face with kind === undefined on a "-1" component', () => {
        const mesh = makePlanarQuad();
        // face.kind left as undefined (the default).
        expect(validateMesh(mesh, '-1')).toEqual([]);
    });
});

describe('rule 7c and the classifier agree on a nearly similar rail pair (found by the tool fuzzer)', () => {
    // A sliver quad from `line-converging-scale`: railA a 1.2° arc of
    // radius 1.25, railB a line 38.7× as long. On the classifier's uniform
    // grid the span ratio is constant (an arc's equal-angle chords against
    // a line's equal steps); on rule 7c's grid, which mixes 1/8 and 1/4
    // spans, it is off by 3e-5. The face is a general ruled face, not a
    // broken cone.
    function arcAgainstLine(): { mesh: HalfEdgeMesh; face: Face } {
        const mesh = new HalfEdgeMesh();
        const sweep = 0.020667815036561343;
        const c = new Vector3(-4.5, -1.5, 0);
        const r = 1.25;
        const a1 = mesh.addVertex(new Vector3(-5.75, -1.5, 0));
        const a0 = mesh.addVertex(new Vector3(c.x - r * Math.cos(sweep), c.y - r * Math.sin(sweep), 0));
        const b1 = mesh.addVertex(new Vector3(-6, -2.5, 0));
        const b0 = mesh.addVertex(new Vector3(-6, -1.5, 0));
        const arc: ArcCurve = {
            type: 'arc', center: c, normal: new Vector3(0, 0, 1), radius: r,
            refAxis: new Vector3(-1, 0, 0), startAngle: 0, sweepAngle: sweep,
        };
        mesh.makeArcEdge(a1, a0, arc);
        mesh.makeFaceEdge(a0, b1);
        mesh.makeFaceEdge(b1, b0);
        mesh.makeFaceEdge(b0, a1);
        const face = [...mesh.faces.values()][0];
        if (!face || mesh.faces.size !== 1) throw new Error('test setup: expected one quad face');
        const edges = mesh.getFaceHalfEdges(face);
        const i = edges.findIndex((h) => h.curve.type === 'arc');
        face.surface = { kind: 'ruled', railA: edges[i], railB: edges[(i + 2) % 4] };
        return { mesh, face };
    }

    it('the classifier calls it general, so rule 7c does not reject it', () => {
        const { mesh, face } = arcAgainstLine();
        expect(classifyRuling(face)).toBe('general');
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a true cone (similar arcs) still classifies converging and validates', () => {
        const mesh = makeExtrudedHalfDisk(2, 0.5);
        expect(classifyRuling(findRuledFace(mesh))).toBe('converging');
        expect(validateMesh(mesh)).toEqual([]);
    });
});
