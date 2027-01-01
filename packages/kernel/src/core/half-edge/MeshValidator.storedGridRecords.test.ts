// The validator's reading of a stored NURBS surface (rule 7.8) and of a
// stored tangent developable's NURBS directrix (rule 7.6): one test per
// way a record can go wrong after it was built, at the first entry, the
// last entry and each end of a knot vector. The builders refuse these
// records, so each one here is written into a face that was built sound,
// as a damaged file or a stray write would leave it.
//
// These cases came from planting faults in MeshValidator.ts
// (scripts/mutation/run.mjs): each names a check no other test reached.
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { NurbsCurveCubic } from '../math/NurbsMath';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { rewriteFaceSurface } from './EdgeCurveCopy';
import { isNurbsSurfaceBicubicFace, isTangentDevelopable } from './FaceSurface';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

/** A flat 5 × 4 net with one knot inside `u`. */
function flatNurbs(): NurbsSurfaceBicubic {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 5; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(new Vector3(i, j, 0));
            weights.push(1);
        }
    }
    return { degreeU: 3, degreeV: 3, controls, weights, uCount: 5, vCount: 4, knotsU: [0, 0, 0, 0, 0.5, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

function directrix(): NurbsCurveCubic {
    return {
        degree: 3,
        controls: [new Vector3(0, 0, 0), new Vector3(1, 0.3, 0.5), new Vector3(2, 0.5, 0.8), new Vector3(3, 0.3, 0.5), new Vector3(4, 0, 0)],
        weights: [1, 1, 2, 1, 1],
        knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
    };
}

interface StoredSurface { controls: Vector3[]; weights: number[]; knotsU: number[]; knotsV: number[] }
interface StoredDirectrix { controls: Vector3[]; weights: number[]; knots: number[] }

function surfaceProblems(damage: (s: StoredSurface) => void): string[] {
    const mesh = new HalfEdgeMesh();
    const face = mesh.makeNurbsSurfaceBicubicFace(flatNurbs());
    if (!face || !isNurbsSurfaceBicubicFace(face.surface)) throw new Error('the NURBS face was not built');
    rewriteFaceSurface<typeof face.surface>(face, (x) => damage(x.surface as unknown as StoredSurface));
    return validateMesh(mesh).filter((e) => e.includes('nurbs-surface-bicubic'));
}

function directrixProblems(damage: (d: StoredDirectrix) => void): string[] {
    const mesh = new HalfEdgeMesh();
    const face = mesh.makeTangentDevelopableFace(directrix(), [0.1, 0.5]);
    if (!face || !isTangentDevelopable(face.surface)) throw new Error('the tangent developable was not built');
    rewriteFaceSurface<typeof face.surface>(face, (x) => damage(x.directrix as unknown as StoredDirectrix));
    return validateMesh(mesh).filter((e) => e.includes('tangent-developable'));
}

describe('MeshValidator: a stored NURBS surface record (rule 7.8)', () => {
    it('passes as built', () => {
        expect(surfaceProblems(() => {})).toEqual([]);
    });

    const cases: [string, (s: StoredSurface) => void, RegExp][] = [
        ['one control short', (s) => { s.controls.pop(); }, /has 19 controls \(expected countU \* countV = 20\)/],
        ['one control too many', (s) => { s.controls.push(new Vector3(9, 9, 0)); }, /has 21 controls/],
        ['a first control that is not finite', (s) => { s.controls[0].x = NaN; }, /control 0 has non-finite/],
        ['a last control that is not finite', (s) => { s.controls[19].z = Infinity; }, /control 19 has non-finite/],
        ['a missing control', (s) => { (s.controls as unknown[])[7] = null; }, /control 7 has non-finite/],
        ['one weight short', (s) => { s.weights.pop(); }, /has 19 weights/],
        ['a first weight of zero', (s) => { s.weights[0] = 0; }, /weight 0 = 0 is not a positive finite/],
        ['a last weight below zero', (s) => { s.weights[19] = -1; }, /weight 19 = -1 is not a positive finite/],
        ['a weight that is not finite', (s) => { s.weights[3] = Infinity; }, /weight 3 = Infinity is not a positive finite/],
        ['a u knot vector one short', (s) => { s.knotsU.pop(); }, /knotsU has length 8 \(expected count \+ degree \+ 1 = 9\)/],
        ['a v knot vector one too long', (s) => { s.knotsV.push(1); }, /knotsV has length 9 \(expected count \+ degree \+ 1 = 8\)/],
        ['a knot that is not finite', (s) => { s.knotsU[4] = NaN; }, /knotsU\[4\] = NaN is not finite/],
        ['a first knot that is not finite', (s) => { s.knotsV[0] = -Infinity; }, /knotsV\[0\] = -Infinity is not finite/],
        ['knots that fall', (s) => { s.knotsU[4] = -0.5; }, /knotsU is not non-decreasing/],
        ['u knots loose at the start', (s) => { s.knotsU[3] = 0.25; }, /knotsU is not clamped at the start/],
        ['u knots loose at the end, last but one', (s) => { s.knotsU[7] = 0.75; s.knotsU[6] = 0.75; s.knotsU[5] = 0.75; }, /knotsU is not clamped at the end/],
        ['u knots loose at the end, first of the four', (s) => { s.knotsU[5] = 0.75; }, /knotsU is not clamped at the end \(knotsU\[5\]=0\.75/],
        ['v knots loose at the start', (s) => { s.knotsV[1] = 0.25; s.knotsV[2] = 0.25; s.knotsV[3] = 0.25; }, /knotsV is not clamped at the start \(knotsV\[1\]=0\.25/],
        ['v knots loose at the end', (s) => { s.knotsV[4] = 0.5; }, /knotsV is not clamped at the end \(knotsV\[4\]=0\.5/],
    ];
    for (const [name, damage, message] of cases) {
        it(`objects to ${name}`, () => {
            const problems = surfaceProblems(damage);
            expect(problems.length).toBeGreaterThanOrEqual(1);
            expect(problems.join('\n')).toMatch(message);
        });
    }
});

describe('MeshValidator: a stored tangent developable on a NURBS directrix (rule 7.6)', () => {
    it('passes as built', () => {
        expect(directrixProblems(() => {})).toEqual([]);
    });

    const cases: [string, (d: StoredDirectrix) => void, RegExp][] = [
        ['three controls', (d) => { d.controls.length = 3; }, /has 3 controls \(need ≥ 4 for cubic\)/],
        ['one weight short', (d) => { d.weights.pop(); }, /weights length \(4\) mismatches controls \(5\)/],
        ['a knot vector one short', (d) => { d.knots.pop(); }, /knot vector length 8 != n\+p\+2 = 9/],
        ['a first control that is not finite', (d) => { d.controls[0].y = NaN; }, /control 0 has non-finite/],
        ['a last control that is not finite', (d) => { d.controls[4].x = Infinity; }, /control 4 has non-finite/],
        ['a first weight of zero', (d) => { d.weights[0] = 0; }, /weight 0 = 0 is not a positive finite/],
        ['a last weight below zero', (d) => { d.weights[4] = -2; }, /weight 4 = -2 is not a positive finite/],
        ['a weight that is not finite', (d) => { d.weights[2] = NaN; }, /weight 2 = NaN is not a positive finite/],
        ['knots loose at the start', (d) => { d.knots[3] = 0.25; }, /not clamped at the start \(knots\[3\]=0\.25/],
        ['knots loose at the end', (d) => { d.knots[5] = 0.75; }, /not clamped at the end \(knots\[5\]=0\.75/],
        ['knots that fall', (d) => { d.knots[4] = -0.5; }, /not non-decreasing \(knots\[4\]=-0\.5/],
    ];
    for (const [name, damage, message] of cases) {
        it(`objects to ${name}`, () => {
            const problems = directrixProblems(damage);
            expect(problems.length).toBeGreaterThanOrEqual(1);
            expect(problems.join('\n')).toMatch(message);
        });
    }

    it('objects to a directrix of a kind it does not know', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(directrix(), [0.1, 0.5]);
        if (!face || !isTangentDevelopable(face.surface)) throw new Error('the tangent developable was not built');
        rewriteFaceSurface<typeof face.surface>(face, (x) => { (x.directrix as unknown as { degree: number }).degree = 4; });
        expect(validateMesh(mesh).join('\n')).toMatch(/tangent-developable directrix has unknown type 'nurbs-degree-4'/);
    });
});
