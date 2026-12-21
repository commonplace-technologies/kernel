/**
 * A flat face whose outline has an edge carried by value (a
 * `patch-intersection`, where the face meets an imported freeform face)
 * still reads as its plane to the plane-move solve: as a face held beside
 * a move it keeps that plane, and the move refuses only a change to the
 * carried edge's ends (`planArcs`). It read as no frame at all, so a
 * cylinder wall whose cap had such an edge on a hole could not slide
 * (ABC 00061495, 00062894, 00068438: offset.curved-push-unsupported).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { faceFrame } from './PlaneResolveFrames';
import { planarCurvedBoundary } from './OffsetPlan';
import { meshDifference } from '../bsp/MeshBoolean';
import { FRAMES, frameBox, nurbsDomeBox, type Frame } from '../bsp/GridSolids.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

function towerCut(f: Frame): HalfEdgeMesh {
    const box = frameBox(f, new Vector3(1.4, 0.9, 1), new Vector3(2.3, 1.8, 12));
    const r = meshDifference(nurbsDomeBox(f).mesh, box, { refitCurvedFaces: true });
    if (!r.ok) throw new Error(`Boolean failed: ${r.reason}`);
    return r.mesh;
}

function towerWall(mesh: HalfEdgeMesh): Face {
    for (const face of mesh.faces.values()) {
        if (face.surface.kind !== 'planar' || !face.outerLoop) continue;
        if (mesh.getFaceEdges(face, 'outer').some((h) => h.curve.type === 'patch-intersection')) return face;
    }
    throw new Error('no tower wall');
}

describe.each(FRAMES)('A flat face with a patch-intersection edge — $name', (f) => {
    it('reads as its plane, though a translate of it is still checked separately', () => {
        const mesh = towerCut(f);
        const wall = towerWall(mesh);
        expect(planarCurvedBoundary(mesh, wall)).toBeNull();
        const flat = planarCurvedBoundary(mesh, wall, true);
        expect(flat).not.toBeNull();
        const frame = faceFrame(mesh, wall);
        expect(frame?.kind).toBe('plane');
        if (frame?.kind !== 'plane') return;
        expect(Math.abs(frame.normal.dot(flat!.normal.clone().normalize()))).toBeGreaterThan(1 - 1e-9);
    }, 300_000);
});
