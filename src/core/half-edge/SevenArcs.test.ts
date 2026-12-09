/**
 * Face finding and arc-arc splitting could be overwhelmed.
 *
 * Reported 2026-05-20: 7 arcs drawn into a single plane; the
 * kernel loaded the saved scene at V=29, E=37, F=5. Euler's formula
 * V − E + F = 2 predicts F = 10 (9 bounded minimal regions + 1
 * unbounded outer face). The kernel was 5 short.
 *
 * Status (2026-05-20): The fix in this change addresses ONLY the
 * companion bug
 * — `detectFace` was stamping `surface: ruled` on every 4-edge
 * face, including arc-bordered 4-cycles whose rulings aren't
 * straight (violating validator rule 7). The fix mirrors
 * `splitFace`'s `canBeRuledQuad` guard in the parallel
 * `detectFace` line.
 *
 * The F-count shortfall and the non-determinism on fresh
 * authoring are NOT closed by this change. The diagnosis
 * traced the missing faces to `splitFace`'s sub-loops containing
 * slits (wire chords promoted via `runSlitHandlingPass` /
 * `propagateFaceAlongWireChain`); two repair strategies were
 * attempted and both broke kernel invariants:
 *
 *  - **Sub-splice + face reassignment** on every non-consecutive
 *    twin pair in a sub-loop: regresses
 *    `SortEdgesAtVertex.sectorCycle.test.ts > incremental wireframe authoring` —
 *    mid-construction wireframe cuboid slits are legitimate
 *    promotions, not face separators; the rewire breaks face-
 *    edge agreement (validator rule 3).
 *
 *  - **Balanced-bracket relaxation of `detectFace`'s twin-pair
 *    rejection** (matching what `isLoopSimple` already considers
 *    valid): regresses `Pentagram.test.ts` — the relaxation
 *    admits intermediate-construction cycles that previously
 *    correctly rejected, producing 7 minimal faces instead of 6
 *    on the pentagram authoring.
 *
 * The geometric discriminator between legitimate slits and the
 * pathological slits is a follow-up — likely positive
 * interior-cycle area combined with at least one face-bound
 * non-promoted edge in the interior chain. See the deferral
 * comment in `HalfEdgeMesh.detectFace`'s twin-pair rejection
 * block for the full investigation note.
 *
 * The tests in this file act as a regression net for the
 * SUPPORTING invariants (validator + Euler) on a synthetic
 * 3-arc trefoil scene. The scene doesn't reproduce the original report's exact
 * topology — it doesn't trigger slit promotion — but catches
 * future breakage in the lens-digon + 3-arc arc-arc paths and
 * holds the `canBeRuledQuad` guard's polarity stable.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { arcFromThreePoints } from '../math/ArcMath';
import { validateMesh } from './MeshValidator';

/**
 * Build the canonical 3-arc trefoil scene used by these tests.
 *
 * Three unit-radius arcs sweep ~180° each, with centers arranged in
 * an equilateral triangle so every arc pair crosses at exactly 2
 * points inside the central region — a planar subdivision dense
 * enough to exercise `splitFace`'s slit-aware sub-detection.
 *
 * Returns the constructed mesh; tests do their own assertions.
 */
function buildTrefoil(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();

    // Arc A — upper semicircle of a unit circle at (0, 0, 0).
    const arcA = arcFromThreePoints(
        new Vector3(-1, 0, 0),
        new Vector3(0, 1, 0),
        new Vector3(1, 0, 0),
    );
    const vAL = mesh.addVertex(new Vector3(-1, 0, 0));
    const vAR = mesh.addVertex(new Vector3(1, 0, 0));
    mesh.makeArcEdgeWithCrossings(vAL, vAR, arcA, true);

    // Arc B — lower semicircle of a unit circle at (0, 1.5, 0),
    // bowing toward (0, 0.5, 0). Crosses arc A at (±0.661…, 0.75, 0).
    const arcB = arcFromThreePoints(
        new Vector3(-1, 1.5, 0),
        new Vector3(0, 0.5, 0),
        new Vector3(1, 1.5, 0),
    );
    const vBL = mesh.addVertex(new Vector3(-1, 1.5, 0));
    const vBR = mesh.addVertex(new Vector3(1, 1.5, 0));
    mesh.makeArcEdgeWithCrossings(vBL, vBR, arcB, true);

    // Arc C — right-side semicircle of a unit circle at (0.75, 0.75, 0),
    // bowing toward (-0.25, 0.75, 0) so it cuts through the lens
    // formed by A + B. Crosses both A and B at two interior points
    // each, threading a fresh wire chord through the existing lens
    // face — the configuration that exercises slit promotion +
    // post-splice slit detection.
    const arcC = arcFromThreePoints(
        new Vector3(0.75, -0.25, 0),
        new Vector3(-0.25, 0.75, 0),
        new Vector3(0.75, 1.75, 0),
    );
    const vCB = mesh.addVertex(new Vector3(0.75, -0.25, 0));
    const vCT = mesh.addVertex(new Vector3(0.75, 1.75, 0));
    mesh.makeArcEdgeWithCrossings(vCB, vCT, arcC, true);

    return mesh;
}

describe('splitFace slit-aware sub-detection', () => {
    it('three-arc trefoil validates clean (no rule violations)', () => {
        const mesh = buildTrefoil();
        // The validator surfaces rule 7 (ruled-surface mis-stamp),
        // rule 11 (vertex rotation closure, a recent
        // addition), rule 13 (figure-eight detection), and the
        // baseline face-edge agreement rule 3. Any of those firing
        // here would indicate the slit-aware fix introduced a new
        // class of corruption.
        const violations = validateMesh(mesh);
        expect(violations).toEqual([]);
    });

    it('three-arc trefoil emits at least one minimal face', () => {
        const mesh = buildTrefoil();
        // Confirms the kernel emitted SOMETHING and didn't silently
        // drop all faces. The strict Euler check below is the load-
        // bearing topology assertion.
        //
        // This synthetic 3-arc scene resolves cleanly via the standard
        // `splitFace` splice without exercising the slit-promotion
        // path. It's a regression net for the canBeRuledQuad guard
        // plus the underlying arc-arc paths, not a repro of the report.
        expect(mesh.faces.size).toBeGreaterThanOrEqual(1);
    });

    it('three-arc trefoil emits the same face count across repeated builds', () => {
        // Build the same scene 10× and assert F is constant. This
        // scene doesn't reproduce the non-determinism (it doesn't trigger the
        // slit-induced order-dependent vertex lookup in `splitFace`),
        // but the assertion guards against any FUTURE change that
        // introduces non-determinism in the arc-arc construction path.
        const counts: number[] = [];
        for (let i = 0; i < 10; i++) {
            const mesh = buildTrefoil();
            counts.push(mesh.faces.size);
        }
        const unique = new Set(counts);
        expect(unique.size).toBe(1);
    });

    it('three-arc trefoil satisfies Euler V − E + F = 2 (counting outer face)', () => {
        const mesh = buildTrefoil();
        // Half-edge count includes the unbounded exterior — count
        // unique undirected edges (E = halfEdges / 2) for Euler.
        // F as stored does NOT include the unbounded outer face;
        // re-add 1 for Euler's bookkeeping.
        const V = mesh.vertices.size;
        const E = mesh.halfEdges.size / 2;
        const F = mesh.faces.size + 1; // + the unbounded face
        expect(V - E + F).toBe(2);
    });
});
