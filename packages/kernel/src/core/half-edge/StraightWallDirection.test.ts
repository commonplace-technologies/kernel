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
import { freeformSweep } from './FreeformShift';
import { computeSignedVolume, validateMesh } from './MeshValidator';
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

describe('freeformSweep', () => {
    it('sweeps a post\'s freeform top straight down the post, from a direction that leans off it', () => {
        const mesh = post(), face = top(mesh);
        // The flat top as a bicubic NURBS patch, trimmed to the same circle.
        const at = (i: number) => -3 + 2 * i;
        face.surface = {
            kind: 'trimmed-patch', reversed: false,
            patch: {
                kind: 'nurbs-surface-bicubic',
                surface: {
                    degreeU: 3, degreeV: 3, uCount: 4, vCount: 4,
                    controls: Array.from({ length: 16 }, (_, k) => new Vector3(at(k >> 2), at(k & 3), 3)),
                    weights: new Array(16).fill(1), knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
                },
            } as Extract<Face['surface'], { kind: 'trimmed-patch' }>['patch'],
        };
        const sweep = freeformSweep(mesh, face, leaning(0.02).multiplyScalar(-0.5))!;
        expect(validateMesh(sweep)).toEqual([]);
        expect(Math.abs(computeSignedVolume(sweep))).toBeCloseTo(Math.PI * 4 * 0.5, 6);
        const box = sweep.boundingBox()!;
        expect(box.min.distanceTo(new Vector3(-2, -2, 2.5))).toBeLessThan(1e-6);
        expect(box.max.distanceTo(new Vector3(2, 2, 3))).toBeLessThan(1e-6);
    });
});
