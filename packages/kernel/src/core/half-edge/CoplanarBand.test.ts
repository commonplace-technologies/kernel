/**
 * Two flat faces a few 1e-11 apart, at a size where the face × face solve
 * judges a pair at 1e-12, read as two parallel planes and no overlap; in
 * the imprint's band they are one plane (ABC 00060088: a push's cutter
 * wall 3e-11 off the host's flat face beside it).
 */
import '../kernel';
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import './CurvedSurfaceBuilders';
import { coplanarBands } from './CoplanarBand';
import { faceFaceCurves, loadFaceIntersectionSolver } from '../math/FaceIntersection';

beforeAll(async () => { await loadFaceIntersectionSolver(); });

function box(min: Vector3, max: Vector3): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min, max });
    for (const f of m.faces.values()) f.surface = { kind: 'planar' };
    return m;
}

/** The face of `m` whose vertices all have `x` within `eps` of `x`. */
function faceAtX(m: HalfEdgeMesh, x: number): Face {
    return [...m.faces.values()].find((f) => m.getFaceVertices(f).every((v) => Math.abs(v.position.x - x) <= 1e-9))!;
}

for (const s of [1e-3, 1, 100]) {
    describe(`two boxes side by side, scale ${s}`, () => {
        const gap = 3e-8 * s;
        const tol = 1e-7 * s;
        const a = box(new Vector3(0, 0, 0), new Vector3(s, s, s));
        const b = box(new Vector3(s + gap, 0.25 * s, 0.25 * s), new Vector3(2 * s, 0.75 * s, 0.75 * s));
        const fa = faceAtX(a, s);
        const fb = faceAtX(b, s + gap);
        const faces = new Map([...a.faces, ...b.faces]);

        it('the solve at its own band reads parallel planes', () => {
            const r = faceFaceCurves(fa, fb, { faces });
            expect(r.kind).toBe('intersection');
            if (r.kind === 'intersection') expect(!!r.overlap).toBe(false);
        });

        it('in the imprint band the two are one plane, and the solve reads their overlap', () => {
            const band = coplanarBands(a, b, faces, tol)(fa, fb);
            expect(band).not.toBeNull();
            const r = faceFaceCurves(fa, fb, { faces, tol: band! });
            expect(r.kind === 'intersection' && !!r.overlap).toBe(true);
        });

        it('faces farther apart than the band are not', () => {
            const far = box(new Vector3(s + 3 * tol, 0.25 * s, 0.25 * s), new Vector3(2 * s, 0.75 * s, 0.75 * s));
            expect(coplanarBands(a, far, new Map([...a.faces, ...far.faces]), tol)(fa, faceAtX(far, s + 3 * tol))).toBeNull();
        });

        it('a face that is not parallel is not', () => {
            const top = [...a.faces.values()].find((f) => a.getFaceVertices(f).every((v) => Math.abs(v.position.z - s) <= 1e-9))!;
            expect(coplanarBands(a, b, faces, tol)(top, fb)).toBeNull();
        });
    });
}
