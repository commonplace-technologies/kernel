/**
 * An inward push of a flat wall whose corner meets a wall at 45° and whose
 * slide is refused (the corner, slid along the slanted wall, would cross a
 * notch's wall beside it). The rigid move along the wall's normal that
 * the push then tried turned the slanted wall about its far edge: still
 * flat, so no check read it, and the outline swung out over a triangle
 * larger than the strip the push took away. The part gained volume on an
 * inward push (nightly verb soak, seed 22). A wall that would leave its
 * plane sends the push to the carve, which keeps every wall in its plane.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';

const R = Math.SQRT1_2 * 3; // 2.1213…: the slanted wall runs along y = x + (R − 1).

/**
 * The outline of the soak's part, seen from above: a square turned 45°,
 * a tab on its left whose right side (x = 1, y from R to 2.5) is the
 * pushed wall, the slanted wall running up and right from that side's
 * foot, and a notch under the tab (y 1.5 to 1.875).
 */
const S = 0.5 + Math.SQRT1_2 / 2;
const OUTLINE: [number, number][] = [
    [1, 1.875], [1, 1.5], [0.5, 1.5], [1.5, 0.5], [1.5 + Math.SQRT2, 0.5 + Math.SQRT2],
    [1 + S, R + S], [1, R], [1, 2.5], [0.5, 2.5], [0.5, 1.875],
];

function part(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, OUTLINE.map(([x, y]) => new Vector3(x, y, 0)), 2);
    return mesh;
}

function verbContext(mesh: HalfEdgeMesh): MeshHostContext {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    activeMesh(ctx).fromJSON(mesh.toJSON());
    return ctx;
}

/** The wall at x = 1 between y = R and y = 2.5. */
const tabSide = (mesh: HalfEdgeMesh): Face => {
    const f = [...mesh.faces.values()].find((g) => {
        const n = flatFaceNormal(mesh, g);
        const vs = mesh.getFaceVertices(g);
        return !!n && Math.abs(n.x - 1) < 1e-9 && vs.every((v) => Math.abs(v.position.x - 1) < 1e-9) && vs.some((v) => Math.abs(v.position.y - 2.5) < 1e-9);
    });
    if (!f) throw new Error('no tab side');
    return f;
};

beforeAll(async () => {
    await Promise.all([loadKernel(), loadExactCarve()]);
}, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('Offset (push) — a wall beside one at 45°, its slide refused', () => {
    it('pushed in, it loses volume and the slanted wall keeps its plane', async () => {
        const ctx = verbContext(part());
        const mesh = activeMesh(ctx);
        const before = computeSignedVolume(mesh);
        const r = await pushFaceVerb(ctx, { faceId: tabSide(mesh).id, distance: -0.25 });
        expect(r.ok).toBe(true);
        const after = activeMesh(ctx);
        expect(validateMesh(after)).toEqual([]);
        expect(computeSignedVolume(after)).toBeLessThan(before);
        // Every corner on the slanted wall's line stays on it: y − x = R − 1.
        const onSlant = [...after.vertices.values()].filter((v) => v.position.x > 1 + 1e-9 && v.position.y > 2.2);
        for (const v of onSlant) expect(v.position.y - v.position.x).toBeCloseTo(R - 1, 9);
    }, 60_000);
});
