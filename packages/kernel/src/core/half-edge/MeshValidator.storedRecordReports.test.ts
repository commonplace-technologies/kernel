// The whole report for a stored NURBS record damaged in ways a sample of
// planted faults showed no test reading: a count of three, a count that
// is not whole, knots that fall at the very start, the indices a message
// prints, and a directrix record with no knots or no degree. Each list is
// compared entire, so a second report beside the first fails too.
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

interface StoredSurface { uCount: number; vCount: number; knotsU: number[]; knotsV: number[] }
interface StoredDirectrix { degree?: number; knots?: number[] }

const ids = (problems: string[]): string[] => problems.map((p) => p.replace(/\bz[0-9a-z]+_[0-9a-z]+\b/g, '<id>'));

function surfaceReport(damage: (s: StoredSurface) => void): string[] {
    const mesh = new HalfEdgeMesh();
    const face = mesh.makeNurbsSurfaceBicubicFace(flatNurbs());
    if (!face || !isNurbsSurfaceBicubicFace(face.surface)) throw new Error('the NURBS face was not built');
    rewriteFaceSurface<typeof face.surface>(face, (x) => damage(x.surface as unknown as StoredSurface));
    return ids(validateMesh(mesh));
}

function directrixReport(damage: (d: StoredDirectrix) => void): string[] {
    const mesh = new HalfEdgeMesh();
    const face = mesh.makeTangentDevelopableFace(directrix(), [0.1, 0.5]);
    if (!face || !isTangentDevelopable(face.surface)) throw new Error('the tangent developable was not built');
    rewriteFaceSurface<typeof face.surface>(face, (x) => damage(x.directrix as unknown as StoredDirectrix));
    return ids(validateMesh(mesh));
}

const SURFACE = 'Face <id>: nurbs-surface-bicubic';
const DIRECTRIX = 'Face <id>: tangent-developable';
const UNKNOWN = `${DIRECTRIX} directrix has unknown type 'unknown'; admitted: 'bezier-cubic', 'rational-bezier-cubic', NurbsCurveCubic.`;

describe('MeshValidator: the whole report for a damaged stored NURBS surface', () => {
    const cases: [string, (s: StoredSurface) => void, string][] = [
        ['three controls across v', (s) => { s.vCount = 3; }, `${SURFACE} has countV=3 (must be an integer ≥ 4 for a cubic surface).`],
        ['three controls across u', (s) => { s.uCount = 3; }, `${SURFACE} has countU=3 (must be an integer ≥ 4 for a cubic surface).`],
        ['a v count that is not whole', (s) => { s.vCount = 4.5; }, `${SURFACE} has countV=4.5 (must be an integer ≥ 4 for a cubic surface).`],
        ['a u count that is not whole', (s) => { s.uCount = 5.5; }, `${SURFACE} has countU=5.5 (must be an integer ≥ 4 for a cubic surface).`],
        ['u knots that fall after the first', (s) => { s.knotsU[0] = 0.5; }, `${SURFACE} knotsU is not non-decreasing (knotsU[1]=0 < knotsU[0]=0.5).`],
        ['v knots that fall after the first', (s) => { s.knotsV[0] = 0.5; }, `${SURFACE} knotsV is not non-decreasing (knotsV[1]=0 < knotsV[0]=0.5).`],
        ['a knot inside that is not a number', (s) => { s.knotsU[4] = NaN; }, `${SURFACE} knotsU[4] = NaN is not finite.`],
        ['a first knot that is not a number', (s) => { s.knotsU[0] = NaN; }, `${SURFACE} knotsU[0] = NaN is not finite.`],
    ];
    for (const [name, damage, problem] of cases) {
        it(`${name}: one problem`, () => {
            expect(surfaceReport(damage)).toEqual([problem]);
        });
    }
});

describe("MeshValidator: the whole report for a damaged tangent developable's directrix", () => {
    it('knots that fall: the two entries, by index and value', () => {
        expect(directrixReport((d) => { d.knots![4] = -0.5; })).toEqual([
            `${DIRECTRIX} NURBS directrix knot vector is not non-decreasing (knots[4]=-0.5 < knots[3]=0).`,
        ]);
    });

    it('a knot that falls among the last four: loose at the end, and falling', () => {
        expect(directrixReport((d) => { d.knots![5] = 0.25; })).toEqual([
            `${DIRECTRIX} NURBS directrix knot vector is not clamped at the end (knots[5]=0.25 vs knots[end]=1).`,
            `${DIRECTRIX} NURBS directrix knot vector is not non-decreasing (knots[5]=0.25 < knots[4]=0.5).`,
        ]);
    });

    it('a record with a degree and no knots is of no known kind', () => {
        expect(directrixReport((d) => { delete d.knots; })).toEqual([UNKNOWN]);
    });

    it('a record with knots and no degree is of no known kind', () => {
        expect(directrixReport((d) => { delete d.degree; })).toEqual([UNKNOWN]);
    });
});
