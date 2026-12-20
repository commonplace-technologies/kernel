/**
 * ADR-309 D5: decide tighter than you check. Two boxes stand a gap apart,
 * from well inside the band the Boolean decides coincidence with to well
 * past it, with tolerant edges on neither, one or both, and the gap along
 * one axis or all three. Whatever the Boolean decides at a gap, its result
 * must pass the validator, whose bands are never narrower: an answer it
 * then refuses (`validate:invalid`) means a decision wider than the check.
 * The volume is the boxes' own within the gap's reach: joined tops move a
 * face by at most the band.
 *
 * A refusal is allowed only where it is recorded below, each with its
 * issue: a recorded case that answers fails too, so the record is taken
 * out when the refusal is fixed (https://github.com/commonplace-technologies/kernel/issues/652).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
}, 120_000);

type Op = 'union' | 'intersection' | 'difference';
const OPS: readonly Op[] = ['union', 'intersection', 'difference'];
const AXES = { z: [0, 0, 1], x: [1, 0, 0], xyz: [1, 1, 1] } as const;
// Multiples of the larger of the tolerance and the weld: inside the band, across its edge, and past it.
const STEPS = [0.3, 0.6, 0.9, 1.05, 1.1, 1.6, 2.2, 3, 5, 20];

// None today: a refusal found here is recorded as `key → stage:reason` with its issue.
const REFUSED = new Map<string, string>();

function boxes(gap: Vector3, tol: number, who: string): [HalfEdgeMesh, HalfEdgeMesh] {
    const a = new HalfEdgeMesh();
    addCuboidShell(a, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
    const b = new HalfEdgeMesh();
    addCuboidShell(b, { min: new Vector3(1, 1, 0).add(gap), max: new Vector3(3, 3, 1).add(gap) });
    if (who.includes('A')) for (const h of a.halfEdges.values()) h.tol = tol;
    if (who.includes('B')) for (const h of b.halfEdges.values()) h.tol = tol;
    return [a, b];
}

// The shared block of A = [0,2]²×[0,1] and B moved by `g`, each box 4.
function volume(op: Op, g: Vector3): number {
    const shared = (1 - g.x) * (1 - g.y) * (1 - g.z);
    return op === 'union' ? 8 - shared : op === 'intersection' ? shared : 4 - shared;
}

describe('exact Boolean: the decision band against the validator (ADR-309 D5)', () => {
    const cases: Array<[number, string]> = [[0, ''], [1e-6, 'A'], [1e-6, 'B'], [1e-6, 'AB'], [1e-5, 'A'], [1e-5, 'B'], [1e-5, 'AB']];
    for (const [tol, who] of cases) {
        it(`tolerance ${tol || 'none'}${who ? ` on ${who}` : ''}`, () => {
            const weld = withOperandWeld(boxes(new Vector3(), 0, ''), () => activeWeldTolerance());
            const unit = Math.max(tol, weld);
            // The farthest the Boolean may join two points: the weld plus each side's tolerance.
            const band = weld + (who.includes('A') ? tol : 0) + (who.includes('B') ? tol : 0);
            const wrong: string[] = [];
            for (const k of STEPS) for (const [axis, dir] of Object.entries(AXES)) for (const op of OPS) {
                const g = new Vector3(...dir).multiplyScalar(k * unit);
                const key = `${tol ? tol.toExponential() : 0} ${who || '-'} ${k} ${axis} ${op}`;
                const [a, b] = boxes(g, tol, who);
                const r = withOperandWeld([a, b], () => exactBoolean(a, b, op));
                const known = REFUSED.get(key);
                if (r.kind !== 'exact') {
                    if (known !== `${r.stage}:${r.reason}`) wrong.push(`${key}: refused ${r.stage}:${r.reason}`);
                    continue;
                }
                if (known) { wrong.push(`${key}: answers now; take it out of REFUSED`); continue; }
                const errors = validateMesh(r.mesh, '+1', { expectClosed: true });
                if (errors.length > 0) { wrong.push(`${key}: invalid, ${String(errors[0])}`); continue; }
                // A face joined across the gap moves by at most the band, over at most the boxes' 8 of top.
                const off = Math.abs(computeSignedVolume(r.mesh) - volume(op, g));
                if (off > 8 * band) wrong.push(`${key}: volume off by ${off}`);
            }
            expect(wrong).toEqual([]);
        });
    }
});
