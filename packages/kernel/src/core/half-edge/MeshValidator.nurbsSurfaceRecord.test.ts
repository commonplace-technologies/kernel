// Rule 7.8, the stored record of a bicubic NURBS face: a degree wrong in
// one direction only, knots that are all one value, and the order the two
// knot lists are read in: a fault in the u knots is reported and the v
// knots are then left unread, whatever is wrong with them.
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { rewriteFaceSurface } from './EdgeCurveCopy';
import { isNurbsSurfaceBicubicFace } from './FaceSurface';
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

interface Stored { degreeU: number; degreeV: number; knotsU: number[]; knotsV: number[] }

/** What rule 7.8 says of the face built sound and then damaged, ids written `#`. */
function report(damage: (s: Stored) => void): string[] {
    const mesh = new HalfEdgeMesh();
    const face = mesh.makeNurbsSurfaceBicubicFace(flatNurbs());
    if (!face || !isNurbsSurfaceBicubicFace(face.surface)) throw new Error('the NURBS face was not built');
    rewriteFaceSurface<typeof face.surface>(face, (x) => damage(x.surface as unknown as Stored));
    return validateMesh(mesh)
        .filter((p) => p.includes('nurbs-surface-bicubic'))
        .map((p) => p.replace(/^Face \S+:/, 'Face #:'));
}

const P = 'Face #: nurbs-surface-bicubic';

describe('rule 7.8a: the degrees', () => {
    it('a u degree of two', () => {
        expect(report((s) => { s.degreeU = 2; })).toEqual([`${P} has degreeU=2, degreeV=3 (only bicubic surfaces are supported).`]);
    });

    it('a v degree of four', () => {
        expect(report((s) => { s.degreeV = 4; })).toEqual([`${P} has degreeU=3, degreeV=4 (only bicubic surfaces are supported).`]);
    });
});

describe('rule 7.8g: knots that span nothing', () => {
    it('u knots all one value', () => {
        expect(report((s) => { s.knotsU = Array<number>(9).fill(2); })).toEqual([
            `${P} knotsU has degenerate parameter range (start 2 equals end 2).`,
        ]);
    });

    it('v knots all one value', () => {
        expect(report((s) => { s.knotsV = Array<number>(8).fill(0); })).toEqual([
            `${P} knotsV has degenerate parameter range (start 0 equals end 0).`,
        ]);
    });
});

describe('rule 7.8: a fault in the u knots ends the reading of the face', () => {
    const cases: Array<[string, (k: number[]) => void, string]> = [
        ['one short', (k) => { k.pop(); }, 'knotsU has length 8 (expected count + degree + 1 = 9).'],
        ['with a knot that is not a number', (k) => { k[4] = Infinity; }, 'knotsU[4] = Infinity is not finite.'],
        ['that fall', (k) => { k[4] = -0.5; }, 'knotsU is not non-decreasing (knotsU[4]=-0.5 < knotsU[3]=0).'],
        ['loose at the start', (k) => { k[3] = 0.25; }, 'knotsU is not clamped at the start (knotsU[3]=0.25 vs knotsU[0]=0).'],
        ['loose at the end', (k) => { k[5] = 0.75; }, 'knotsU is not clamped at the end (knotsU[5]=0.75 vs knotsU[end]=1).'],
        ['all one value', (k) => { k.fill(1); }, 'knotsU has degenerate parameter range (start 1 equals end 1).'],
    ];
    it.each(cases)('u knots %s, and v knots one short: only the u knots are reported', (_name, damage, said) => {
        expect(report((s) => { damage(s.knotsU); s.knotsV.pop(); })).toEqual([`${P} ${said}`]);
    });

    it('sound u knots, and v knots one short', () => {
        expect(report((s) => { s.knotsV.pop(); })).toEqual([`${P} knotsV has length 7 (expected count + degree + 1 = 8).`]);
    });
});
