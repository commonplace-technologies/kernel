/**
 * The push's grow fallback fuses its prism into a solid the composer would
 * facet (`fuseGrownPrismExactly`, `GrownFaceOverlap.ts`).
 *
 * The stepped solid of `OffsetCore.growOverlap.test.ts`: box B stands on
 * box A's side, and B's bottom pushed down past A's bottom lays the grow
 * fallback's prism wall on A's wall. With a round hole through A, the solid
 * has a curved face, so the composer's fuse is not taken (it would facet
 * the hole); the exact Boolean fuses the prism and the hole stays
 * one cylinder. With a round hole through B, the pushed face has a hole of
 * its own: the hole goes on down through the prism. Before, both pushes
 * were refused (offset.invalid-result), and before that the prism's wall
 * was left lying on A's wall (ABC 00063514, 00065346; NIST CTC 04).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { drawCircle } from '../verbs/circleVerb';
import { activeMesh } from '../verbs/VerbCore';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { composeAssemblySyncIfReady, loadBooleanComposer } from '../bsp/BooleanComposer.testutil';
import { loadCoincidentFaces } from '../half-edge/CoincidentFacesCore';

beforeAll(async () => {
    await Promise.all([loadBooleanComposer(), loadExactCarve(), loadCoincidentFaces()]);
}, 60_000);

const T = 60_000;
type V3 = [number, number, number];

function stepped(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const box = (min: V3, max: V3): HalfEdgeMesh => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
        return m;
    };
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    // A's wall x = 2 spans z 0.5 to 1.5; B stands beside it from z = 1 to 2.
    mesh.fromJSON(composeAssemblySyncIfReady([box([0, 0, 0.5], [2, 2, 1.5]), box([2, 0.5, 1], [3, 1, 2])], [], { analyticRetag: false })!.mesh.toJSON());
    return { ctx, mesh };
}

/** The face of `mesh` whose outline lies in plane z = `z`, on the side of x = 2 that `inB` says. */
const flatAt = (mesh: HalfEdgeMesh, z: number, inB: boolean): Face => [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer')
    .every((v) => Math.abs(v.position.z - z) < 1e-9 && (inB ? v.position.x > 2 - 1e-9 : v.position.x < 2 + 1e-9)))!;
const disc = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f, 'all').every((h) => h.curve.type === 'arc'))!;
const arcs = (mesh: HalfEdgeMesh): number => [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc').length;

/** Draw a circle on `host` and push it through `depth`. */
async function drill(ctx: MeshHostContext, mesh: HalfEdgeMesh, host: Face, center: V3, radius: number, depth: number): Promise<void> {
    expect((await drawCircle(ctx, { center, radius, hostFaceId: host.id })).error).toBeUndefined();
    expect((await pushFaceVerb(ctx, { faceId: disc(mesh).id, distance: -depth })).error).toBeUndefined();
}

describe('Offset push grow fallback on a solid with curved faces: fused exactly', () => {
    it('a hole through A: B\'s bottom pushed past A\'s bottom fuses into A, and the hole stays one cylinder', async () => {
        const { ctx, mesh } = stepped();
        await drill(ctx, mesh, flatAt(mesh, 1.5, false), [1, 1, 1.5], 0.4, 1);
        const rims = arcs(mesh);
        const r = await pushFaceVerb(ctx, { faceId: flatAt(mesh, 1, true).id, distance: 1.5 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkFlatOverlap: true })).toEqual([]);
        expect(arcs(mesh)).toBe(rims);
        expect(computeSignedVolume(mesh)).toBeCloseTo(4 - Math.PI * 0.16 + 0.5 + 0.5 * 1.5, 9);
    }, T);

    it('a hole through B: pushed past A\'s bottom, the hole goes on down through the fused tab', async () => {
        const { ctx, mesh } = stepped();
        await drill(ctx, mesh, flatAt(mesh, 1, true), [2.5, 0.75, 1], 0.15, 1);
        const r = await pushFaceVerb(ctx, { faceId: flatAt(mesh, 1, true).id, distance: 1.5 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkFlatOverlap: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(4 + 0.5 * 2.5 - Math.PI * 0.0225 * 2.5, 9);
        // The hole's wall is still round: no facets.
        expect([...mesh.halfEdges.values()].some((h) => h.curve.type === 'arc' && h.vertex.position.z < 0.5 - 1e-9)).toBe(true);
    }, T);
});
