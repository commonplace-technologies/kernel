/**
 * A plane section that runs along a face's boundary comes back as one
 * curve, not slivers.
 *
 * A cylinder (a circle extruded) and its top cap. The cap's plane cuts
 * the side exactly along the rim, which is the cap's outline and the
 * side's rail. Before the fix both clips read which side of the rim each
 * point of the section fell on, which is rounding: the cap's arc
 * crossings changed sign all along it, and the rim came back as 6, 9 and
 * 26 slivers in the three frames (NIST FTC 10 showed the same on a flat
 * face against a curved face's intersection trim: 28 and 30 pieces about
 * 1e-5 long). The face is closed, so a stretch within the solve's
 * tolerance of its boundary is on it (`BoundaryAlong.ts`).
 */
import '../kernel';
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { RADIAL_FRAMES, at } from '../half-edge/RadialFixtures.testutil';
import { faceFaceCurvesNow } from './FaceFaceIntersection';
import { absorbAlong } from './BoundaryAlong';

for (const [name, f] of Object.entries(RADIAL_FRAMES)) {
    describe(`a cap meets its cylinder along the rim, one curve (${name})`, () => {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(at(f, 0, 0, 0), f.s, f.n, f.u);
        mesh.extrudeFace(disk, 2 * f.s);
        const cap = [...mesh.faces.values()].find((x) => (x.surface?.kind ?? 'planar') === 'planar')!;
        const side = [...mesh.faces.values()].find((x) => x.surface?.kind === 'ruled')!;
        const centre = at(f, 0, 0, 2);
        for (const order of ['cap first', 'side first'] as const) {
            it(order, () => {
                const r = order === 'cap first' ? faceFaceCurvesNow(cap, side, { faces: mesh.faces }) : faceFaceCurvesNow(side, cap, { faces: mesh.faces });
                expect(r.kind).toBe('intersection');
                if (r.kind !== 'intersection') return;
                expect(r.curves.length).toBe(1);
                const c = r.curves[0];
                let length = 0;
                let prev = c.point(0);
                for (let i = 0; i <= 64; i++) {
                    const p = c.point(i / 64);
                    // On the rim: in the cap's plane, at the radius.
                    expect(Math.abs(p.clone().sub(centre).dot(f.n))).toBeLessThan(1e-9 * f.s);
                    expect(Math.abs(p.distanceTo(centre) - f.s)).toBeLessThan(1e-9 * f.s);
                    length += p.distanceTo(prev);
                    prev = p;
                }
                // The whole rim.
                expect(length).toBeGreaterThan(0.99 * 2 * Math.PI * f.s);
            });
        }
    });
}

describe('absorbAlong', () => {
    it('reads an outside stretch along the boundary as inside and merges', () => {
        const pieces = [
            { s0: 0, s1: 0.2, inside: true }, { s0: 0.2, s1: 0.3, inside: false },
            { s0: 0.3, s1: 0.5, inside: true }, { s0: 0.5, s1: 1, inside: false },
        ];
        // Along the boundary up to 0.6 only: the gap closes, the tail stays outside.
        expect(absorbAlong(pieces, (s) => s <= 0.6)).toEqual([{ s0: 0, s1: 0.5, inside: true }, { s0: 0.5, s1: 1, inside: false }]);
    });
});
