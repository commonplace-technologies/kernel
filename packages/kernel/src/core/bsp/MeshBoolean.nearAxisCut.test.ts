/**
 * A box whose face lies a hair off a cylinder's axis plane, and tilted by
 * as little, cut with the cylinder. The face's cut across the cylinder is
 * a sliver of an ellipse millions of times longer than the part (a plane
 * through the axis would cut it along a line). The face's bounds were
 * read off the whole ellipse, so the box the exact engine's point
 * classifier works in was that size, its "on" band with it, and every
 * point read as on the box: the engine refused (`classify:on-sense-unresolved`)
 * and the BSP engine was asked. The bounds are now the swept span's.
 *
 * Found by the verb soak: a Combine intersect of a cylinder with a jittered
 * box baked into a loft (the BSP engine's soup did not close there).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext } from '../commands/MeshHistory';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { drawCircle } from '../verbs/circleVerb';
import { pushFaceParams, pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';
import { loadExactBooleanEngine, meshIntersection } from './MeshBoolean';

beforeAll(async () => { await Promise.all([loadKernel(), loadExactBooleanEngine()]); }, 60_000);

/** A cylinder of radius 0.75 along x from 2 to 4, its axis at y = 2.5, z = 3. */
async function cylinder(): Promise<HalfEdgeMesh> {
    // The disc's front may face either way along x: pushed the way that reaches x = 4.
    for (const distance of [2, -2]) {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        const disc = await drawCircle(ctx, { center: [2, 2.5, 3], radius: 0.75, normal: [1, 0, 0] });
        const pushed = await pushFaceVerb(ctx, pushFaceParams.parse({ faceId: disc.created.faces[0], distance }));
        if (!pushed.ok || ![...mesh.vertices.values()].some((v) => Math.abs(v.position.x - 4) < 1e-9)) continue;
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        return mesh;
    }
    throw new Error('the disc did not push out to x = 4');
}

/** A box under the axis, its face y = 2.5 moved 7.5e-7 out and tilted 1e-7 along x. */
function box(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(1.5, 2, 1), max: new Vector3(4.5, 2.5, 2.5) });
    for (const v of mesh.vertices.values()) if (v.position.y > 2.25) v.position.y = 2.5 + 7.5e-7 + 1e-7 * (v.position.x - 2);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return mesh;
}

describe('a cut across a cylinder a hair off its axis plane', () => {
    it('is made by the exact engine', async () => {
        const r = meshIntersection(box(), await cylinder(), { exactFirst: true, refitCurvedFaces: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.engine?.used).toBe('exact');
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        // The part of the cylinder under both the axis plane and z = 2.5:
        // half the circle's segment 0.25 deep, 2 long. Measured on the
        // faces' tessellation, so to a few percent.
        const segment = (r: number, h: number) => r * r * Math.acos((r - h) / r) - (r - h) * Math.sqrt(2 * r * h - h * h);
        const expected = 2 * (segment(0.75, 0.25) / 2);
        expect(Math.abs(computeSignedVolume(r.mesh) - expected) / expected).toBeLessThan(0.03);
    }, 120_000);
});
