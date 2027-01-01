/**
 * The way the curved walls round a face run (`straightWallDirection`): a
 * thread's side is pushed along the screw's axis, which its crest and root
 * run along, not along the normal of its own outline, a degree off it (ABC
 * 0007 00071608).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { flatFaceNormal } from './FaceRegion';
import { straightWallDirection } from './StraightWallDirection';

beforeAll(async () => { await loadKernel(); });

const UP = new Vector3(0, 0, 1);
const top = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => (flatFaceNormal(mesh, f)?.normalize().dot(UP) ?? 0) > 0.9)!;
/** A round post up from the origin, its top `scale` times as wide as its foot. */
const post = (scale = 1): HalfEdgeMesh => buildMonogonSolid({ center: new Vector3(), axis: UP, radius: 2, height: 3, scale }).mesh;
const leaning = (by: number) => new Vector3(Math.sin(by) * 0.6, Math.sin(by) * 0.8, Math.cos(by));

describe('straightWallDirection', () => {
    it.each([0, 0.006, 0.05])('on a round post: the post\'s own way, from one %f radians off it', (by) => {
        const mesh = post();
        const way = straightWallDirection(mesh, top(mesh), leaning(by))!;
        expect(way.distanceTo(UP)).toBeLessThan(1e-9);
    });

    it('takes the sense of the push', () => {
        const mesh = post();
        expect(straightWallDirection(mesh, top(mesh), leaning(0.02).negate())!.distanceTo(UP.clone().negate())).toBeLessThan(1e-9);
    });

    it('none where the face leans from its walls by design', () => {
        const mesh = post();
        expect(straightWallDirection(mesh, top(mesh), leaning(0.3))).toBeNull();
    });

    it('none where the walls narrow, or are flat', () => {
        const cone = post(0.5);
        expect(straightWallDirection(cone, top(cone), UP)).toBeNull();
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expect(straightWallDirection(box, top(box), UP)).toBeNull();
    });
});
