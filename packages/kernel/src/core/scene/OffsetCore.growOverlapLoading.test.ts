/**
 * The push's grow fallback, before its exact fuse has loaded, says so
 * (`offset.rail-sweep-loading`) and leaves the solid as it was. It used to
 * decline the fuse silently and fall to the "lay a wall on the wall beside
 * it" refusal, a different answer than the loaded fuse gives (hands-on
 * test F1, NIST CTC 01 through the Offset tool, 2026-11-22).
 *
 * The stepped solid with a round hole through A, as
 * `OffsetCore.growOverlapCurved.test.ts`, whose loaded fuse commits.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { offsetParams, pushFaceVerb } from '../verbs/offsetVerb';
import { checkOffset, offsetStep } from '../verbs/offsetStep';
import { VerbOperandError } from '../verbs/VerbCore';
import { drawCircle } from '../verbs/circleVerb';
import { activeMesh } from '../verbs/VerbCore';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { composeAssemblySyncIfReady, loadBooleanComposer } from '../bsp/BooleanComposer.testutil';
import { loadCoincidentFaces } from '../half-edge/CoincidentFacesCore';

/** While `unloaded` is set, the loader answers as if its chunk had not landed yet. */
const gate = vi.hoisted(() => ({ unloaded: false }));
vi.mock('./railSweepLoader', async (importOriginal) => {
    const real = await importOriginal<typeof import('./railSweepLoader')>();
    return {
        ...real,
        railSweepOrNull: () => (gate.unloaded ? null : real.railSweepOrNull()),
    };
});

beforeAll(async () => {
    await Promise.all([loadBooleanComposer(), loadExactCarve(), loadCoincidentFaces()]);
}, 60_000);

type V3 = [number, number, number];

function stepped(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const box = (min: V3, max: V3): HalfEdgeMesh => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
        return m;
    };
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    mesh.fromJSON(composeAssemblySyncIfReady([box([0, 0, 0.5], [2, 2, 1.5]), box([2, 0.5, 1], [3, 1, 2])], [], { analyticRetag: false })!.mesh.toJSON());
    return { ctx, mesh };
}

const flatAt = (mesh: HalfEdgeMesh, z: number, inB: boolean): Face => [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer')
    .every((v) => Math.abs(v.position.z - z) < 1e-9 && (inB ? v.position.x > 2 - 1e-9 : v.position.x < 2 + 1e-9)))!;
const disc = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f, 'all').every((h) => h.curve.type === 'arc'))!;

describe('Offset push grow fallback before the exact fuse has loaded', () => {
    it('is refused as still loading, the solid unchanged', async () => {
        const { ctx, mesh } = stepped();
        expect((await drawCircle(ctx, { center: [1, 1, 1.5], radius: 0.4, hostFaceId: flatAt(mesh, 1.5, false).id })).error).toBeUndefined();
        expect((await pushFaceVerb(ctx, { faceId: disc(mesh).id, distance: -1 })).error).toBeUndefined();
        const faces = mesh.faces.size, volume = computeSignedVolume(mesh);
        gate.unloaded = true;
        // The step the tool's commit runs, without the verb's prepare (which awaits the load).
        let code: string | undefined;
        try {
            const params = offsetParams.parse({ mode: 'push', faceIds: [flatAt(mesh, 1, true).id], distance: 1.5 });
            offsetStep(ctx, params, checkOffset(ctx, params), () => {});
        } catch (e) {
            code = e instanceof VerbOperandError ? e.code : String(e);
        } finally { gate.unloaded = false; }
        expect(code).toBe('offset.rail-sweep-loading');
        expect(mesh.faces.size).toBe(faces);
        expect(computeSignedVolume(mesh)).toBeCloseTo(volume, 9);
    }, 60_000);
});
