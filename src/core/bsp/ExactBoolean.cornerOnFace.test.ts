/**
 * ADR-309 stage 2, vertex–face: a corner or an edge of one solid a
 * fraction of the band from a face of another, above it or pushed into
 * it, is on that face, decided once (`CornerOnFace.ts`). A unit cube
 * turned so one corner points down (`corner`), or turned 45° about x so
 * one edge lies along its bottom (`edge`), stands k bands above the top of
 * the box A = [0,2]²×[0,1] (negative k: into it), with tolerant edges on
 * neither, one or both. Every result must pass the validator and keep the
 * solids' volume (union 5, difference 4; an intersection of solids that
 * only touch is empty). A refusal is allowed only where it is recorded
 * below with its issue, and a recorded case that answers fails too
 * (https://github.com/commonplace-technologies/kernel/issues/742).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
}, 120_000);

type Op = 'union' | 'intersection' | 'difference';
const OPS: readonly Op[] = ['union', 'intersection', 'difference'];
const STEPS = [-20, -3, -1.1, -0.6, 0, 0.6, 1.1, 1.6, 3, 20];
const WANT = { union: 5, intersection: 0, difference: 4 } as const;

// Still refused: the intersection of an edge a fraction of the band into
// the face, where neither or only A is tolerant (it is empty), and a
// corner just past the band.
// https://github.com/commonplace-technologies/kernel/issues/742
const REFUSED = new Map<string, string>([
    ...OPS.map((op) => [`corner 0 -1.1 ${op}`, 'imprint:point-touch'] as const),
    ['edge 0 -0.6 intersection', 'imprint:unpartnered'],
    ['edge 1e-6 A -0.6 intersection', 'imprint:unpartnered'],
    ['edge 1e-6 A -1.1 intersection', 'imprint:unpartnered'],
]);
// Two of three: the third answers.
const EITHER = new Map<string, string>(OPS.map((op) => [`edge 0 -1.1 ${op}`, 'sew:unbalanced-seam'] as const));

function solids(shape: 'corner' | 'edge', h: number, tol: number, who: string): [HalfEdgeMesh, HalfEdgeMesh] {
    const a = new HalfEdgeMesh();
    addCuboidShell(a, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
    const b = new HalfEdgeMesh();
    addCuboidShell(b, { min: new Vector3(-0.5, -0.5, -0.5), max: new Vector3(0.5, 0.5, 0.5) });
    const q = shape === 'corner'
        ? new Quaternion().setFromUnitVectors(new Vector3(-1, -1, -1).normalize(), new Vector3(0, 0, -1))
        : new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 4);
    const low = (shape === 'corner' ? new Vector3(-0.5, -0.5, -0.5) : new Vector3(0, -0.5, -0.5)).applyQuaternion(q);
    bakeRigidTransform(b, new Matrix4().compose(new Vector3(1 - low.x, 1 - low.y, 1 + h - low.z), q, new Vector3(1, 1, 1)));
    if (who.includes('A')) for (const e of a.halfEdges.values()) e.tol = tol;
    if (who.includes('B')) for (const e of b.halfEdges.values()) e.tol = tol;
    return [a, b];
}

describe('exact Boolean: a corner or an edge within the band of a face (ADR-309)', () => {
    const cases: Array<[number, string]> = [[0, ''], [1e-6, 'A'], [1e-6, 'B'], [1e-6, 'AB'], [1e-5, 'A'], [1e-5, 'B'], [1e-5, 'AB']];
    for (const shape of ['corner', 'edge'] as const) {
        for (const [tol, who] of cases) {
            it(`${shape}, tolerance ${tol || 'none'}${who ? ` on ${who}` : ''}`, () => {
                const weld = withOperandWeld(solids(shape, 0, 0, ''), () => activeWeldTolerance());
                const unit = Math.max(tol, weld);
                const band = weld + (who.includes('A') ? tol : 0) + 2 * (who.includes('B') ? tol : 0);
                const wrong: string[] = [];
                const answered = new Set<string>();
                for (const k of STEPS) for (const op of OPS) {
                    const key = `${shape} ${tol ? tol.toExponential() : 0}${who ? ` ${who}` : ''} ${k} ${op}`;
                    const [a, b] = solids(shape, k * unit, tol, who);
                    const r = withOperandWeld([a, b], () => exactBoolean(a, b, op));
                    const known = REFUSED.get(key);
                    if (r.kind !== 'exact') {
                        const got = `${r.stage}:${r.reason}`;
                        if (op === 'intersection' && got === 'select:empty-result') continue;
                        if (known !== got && EITHER.get(key) !== got) wrong.push(`${key}: refused ${got}`);
                        continue;
                    }
                    if (known) { wrong.push(`${key}: answers now; take it out of REFUSED`); continue; }
                    if (EITHER.has(key)) answered.add(key);
                    const errors = validateMesh(r.mesh, '+1', { expectClosed: true });
                    if (errors.length > 0) { wrong.push(`${key}: invalid, ${String(errors[0])}`); continue; }
                    const off = Math.abs(computeSignedVolume(r.mesh) - WANT[op]);
                    if (off > 8 * band) wrong.push(`${key}: volume off by ${off}`);
                }
                if (answered.size === OPS.length) wrong.push(`${shape}: every case of EITHER answers now; take them out`);
                expect(wrong).toEqual([]);
            });
        }
    }
});
