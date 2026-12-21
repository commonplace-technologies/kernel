/**
 * A flat face meeting a grid-kind surface along their exact intersection
 * (a `patch-intersection` edge), pushed into its solid: the cutter prism
 * carries the edge (`ExactCarve`), its wall swept from the edge meets the
 * host along that edge (`SolidImprint`: the edge's own curve), and a hole
 * of the patch cut open stays a hole (`FaceRegion`, read in `(u, v)`).
 *
 * The solid is each grid fixture with a tower subtracted from its top; each
 * tower wall meets the curved top along a `patch-intersection` edge.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { computeMassProperties } from './MassProperties';
import { meshDifference } from '../bsp/MeshBoolean';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { loadKernel } from '../kernelLoad';
import { meshVerbContext } from '../commands/MeshHistory';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { FRAMES, bicubicDomeBox, frameBox, nurbsDomeBox, volumeUnderTop, type Frame, type GridSolid } from '../bsp/GridSolids.testutil';

beforeAll(async () => { await Promise.all([loadExactCarve(), loadKernel()]); });

const T = 600_000;

const CASES: Array<[string, (f: Frame) => GridSolid]> = [
    ['bicubic patch', (f) => bicubicDomeBox(f)],
    ['NURBS surface', nurbsDomeBox],
];

/** The tower's hole: x 1.4..2.3, y 0.9..1.8 (local), from z = 1 up. */
function towerCut(s: GridSolid, f: Frame): HalfEdgeMesh {
    const r = meshDifference(s.mesh, frameBox(f, new Vector3(1.4, 0.9, 1), new Vector3(2.3, 1.8, 12)), { refitCurvedFaces: true });
    if (!r.ok) throw new Error(`Boolean failed: ${r.reason}`);
    return r.mesh;
}

const volume = (m: HalfEdgeMesh): number => computeMassProperties(m).volume ?? NaN;

describe.each(FRAMES)('A cut across a hole of a curved patch — $name', (f) => {
    describe.each(CASES)('%s', (_, make) => {
        it('notches the hole: the hole stays a hole, and the volume is what the box held', () => {
            // The box reaches from the solid into the tower's hole: its cuts
            // of the top end on the hole's edge, and the hole's loop, cut open,
            // still runs as a hole in the patch's (u, v) (it was read as an outline).
            const s = make(f);
            const mesh = towerCut(s, f);
            const r = exactBoolean(mesh, frameBox(f, new Vector3(1.2, 1.0, 1), new Vector3(1.5, 1.7, 12)), 'difference');
            expect(r.kind === 'exact' ? '' : `${r.stage} ${r.reason}`).toBe('');
            if (r.kind !== 'exact') return;
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            const held = volumeUnderTop(s, 1.2, 1.4, 1.0, 1.7, 1);
            expect(Math.abs(volume(mesh) - volume(r.mesh) - held)).toBeLessThan(1e-7 * held);
        }, T);
    });
});

/** A flat tower wall with a `patch-intersection` edge on its outline: the wall at x = 1.4. */
function towerWall(mesh: HalfEdgeMesh): Face {
    for (const face of mesh.faces.values()) {
        if (face.surface.kind !== 'planar' || !face.outerLoop) continue;
        if (mesh.getFaceEdges(face, 'outer').some((h) => h.curve.type === 'patch-intersection')) return face;
    }
    throw new Error('no tower wall');
}

describe.each(CASES)('Push a flat face bounded by a patch-intersection edge into its solid — %s', (_, make) => {
    it('is carved exactly: the pocket\'s wall is swept from the edge', async () => {
        const f = FRAMES[0];
        const s = make(f);
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        mesh.fromJSON(towerCut(s, f).toJSON());
        const wall = towerWall(mesh);
        const before = volume(mesh);
        const dd = 0.2;

        const r = await pushFaceVerb(ctx, { faceId: wall.id, distance: -dd * f.k });
        expect(r.error).toBeUndefined();
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The pocket under the wall swept from the edge, and under the top
        // where the top is lower: x in [1.4 − dd, 1.4], y in [0.9, 1.8], above z = 1.
        const N = 300;
        let held = 0;
        for (let i = 0; i < N; i++) {
            for (let j = 0; j < N; j++) {
                const x = 1.4 - (dd * (i + 0.5)) / N, y = 0.9 + (0.9 * (j + 0.5)) / N;
                held += Math.min(s.topZ(1.4, y) ?? NaN, s.topZ(x, y) ?? NaN) - 1;
            }
        }
        held *= (dd / N) * (0.9 / N) * f.k ** 3;
        expect(Math.abs(before - volume(mesh) - held)).toBeLessThan(1e-6 * held);
    }, T);
});
