/**
 * Moving the seam of a whole-turn `trimmed-rail` wall (`moveRailBandSeam`):
 * the surface and what it hosts stay where they are, the seam's two
 * vertices slide along their rims, and a ruling another edge of the wall
 * reaches is refused with the mesh untouched.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { projectToRailPair } from '../math/RailPairSurface';
import { railPairPoint } from '../math/RailPairEval';
import { monogonHost, localBox, refit } from '../bsp/TrimmedRailRefit.testutil';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { moveRailBandSeam } from './RailBandSeam';

const R = 5, H = 8;

/** A cylinder with a notch through its top rim at +y: its wall is a whole-turn `trimmed-rail` band. */
function notchedWall() {
    const host = monogonHost('cylinder', { radius: R, height: H });
    const { mesh, report } = refit(host, localBox(host, new Vector3(-0.3 * R, 0.6 * R, 0.6 * H), new Vector3(0.3 * R, 1.4 * R, 1.3 * H)));
    return { mesh, wall: mesh.faces.get(report.refitted[0].faceId)! };
}

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
});

describe('moveRailBandSeam', () => {
    it('moves the seam to a clear ruling, keeping the surface and a decal, and puts it back', () => {
        const { mesh, wall } = notchedWall();
        if (wall.surface.kind !== 'trimmed-rail') throw new Error('not a trimmed-rail wall');
        const at = new Vector3(R, 0, 0.4 * H);
        const uv = projectToRailPair(wall.surface.rails, at);
        const { discEdge } = imprintDevelopedCircle(mesh, wall, [uv.u, uv.v], 1);
        const ring = discEdge.vertex.position.clone();
        const before = JSON.stringify(mesh.toJSON());
        // A ruling a little round from the seam, clear of the notch and the decal.
        const undo = moveRailBandSeam(mesh, wall, 0.05);
        expect(undo).not.toBeNull();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        if (wall.surface.kind !== 'trimmed-rail') throw new Error('not a trimmed-rail wall');
        // The decal's center reads the same point at its new u.
        const c = discEdge.curve.type === 'surface-trim' && discEdge.curve.uvCurve.type === 'developed-arc' ? discEdge.curve.uvCurve.center : null;
        expect(railPairPoint(wall.surface.rails, c![0], c![1]).distanceTo(at)).toBeLessThan(1e-9);
        expect(discEdge.vertex.position.distanceTo(ring)).toBeLessThan(1e-12);
        const seam = mesh.getFaceHalfEdges(wall, 'outer').find((h) => h.twin!.face === wall)!;
        expect(seam.vertex.position.distanceTo(railPairPoint(wall.surface.rails, 0, projectToRailPair(wall.surface.rails, seam.vertex.position).v))).toBeLessThan(1e-9);
        undo!();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('refuses a ruling the notch reaches, the mesh untouched', () => {
        const { mesh, wall } = notchedWall();
        if (wall.surface.kind !== 'trimmed-rail') throw new Error('not a trimmed-rail wall');
        const notch = projectToRailPair(wall.surface.rails, new Vector3(0, R, 0.9 * H)).u;
        const before = JSON.stringify(mesh.toJSON());
        expect(moveRailBandSeam(mesh, wall, notch)).toBeNull();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
