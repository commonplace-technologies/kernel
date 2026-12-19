/**
 * ADR-309 D2: a seam's end is judged with its vertex's own band, in the
 * seam finder and the seam pairing, as the sew's coincidence record joins
 * it (https://github.com/commonplace-technologies/kernel/issues/679).
 * Box B, its edges tolerant to 1e-5 (an imported part), stands with its
 * tops a fraction of that above A's. Where B's
 * wall is cut by A's wall, the cut ends on B's tolerant top edge, up to
 * the gap past the end of A's wall: the finder read that end with the cut
 * edge's tube (none), so B had no seam there, and the Boolean was refused
 * as unpartnered for every operation and gap from 0.5 to 0.95 of the
 * tolerance. The end vertex's band is the tolerance of the edge it lies
 * on, as the sew reads it.
 *
 * The union then merged the two tops across their seams within the
 * seams' tolerance, but the region rebuild judged the merged face flat by
 * the planarity band alone (its corners 7e-6 apart), so an edge the face
 * now had on both sides stayed as a slit, and the face was refused as not
 * simple. A face the merge took as flat on its own plane is flat to the
 * rebuild too.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
}, 120_000);

const TOL = 1e-5;

function operands(gap: number): [HalfEdgeMesh, HalfEdgeMesh] {
    const a = new HalfEdgeMesh();
    addCuboidShell(a, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
    const b = new HalfEdgeMesh();
    addCuboidShell(b, { min: new Vector3(1, 1, gap), max: new Vector3(3, 3, 1 + gap) });
    for (const h of b.halfEdges.values()) h.tol = TOL;
    return [a, b];
}

// The 1×1 column the boxes share, and each box's 4: within the tolerance the tops are one plane.
const WANT = { intersection: 1, difference: 3, union: 7 } as const;

describe('exact Boolean: B\'s tops a fraction of its tolerance off A\'s (ADR-309)', () => {
    for (const k of [0.5, 0.7, 0.8, 0.95]) {
        for (const op of ['union', 'intersection', 'difference'] as const) {
            it(`${op}, tops ${k} of the tolerance apart`, () => {
                const [a, b] = operands(k * TOL);
                const r = withOperandWeld([a, b], () => exactBoolean(a, b, op));
                if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
                expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
                expect(Math.abs(computeSignedVolume(r.mesh) - WANT[op])).toBeLessThan(4 * TOL);
            });
        }
    }
});
