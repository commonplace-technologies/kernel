/**
 * ADR-026 4c-4 control — `inner-loop-uv-inverse-failed` can never fire for
 * a `developed-arc` ring, because the gateway never inverts one: its
 * `(u, v)` comes straight off the descriptor.
 *
 * The rail-pair inverse (`projectPointToRuledUV`) is stubbed to fail. A
 * decal still tessellates, closed and on the wall; a window DRAWN on the
 * same wall (whose rim can only be placed by inversion) raises the typed
 * rejection under the same stub — so the stub bites, and the decal is
 * genuinely on the descriptor path.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { validateMesh } from '../half-edge/MeshValidator';
import { tessellateMeshForBsp, BooleanTessellationRejection } from './TessellationGateway';
import { assembleBrep } from './AssembleBrep';

const inverse = vi.hoisted(() => ({ fail: false, calls: 0 }));
vi.mock('../half-edge/PointLocation', async (importOriginal) => {
    const real = await importOriginal<typeof import('../half-edge/PointLocation')>();
    return {
        ...real,
        projectPointToRuledUV: (...args: Parameters<typeof real.projectPointToRuledUV>) => {
            inverse.calls++;
            return inverse.fail ? null : real.projectPointToRuledUV(...args);
        },
    };
});

beforeAll(async () => { await loadHostPatchImpl(); });

function withFailingInverse<T>(fn: () => T): T {
    inverse.fail = true;
    inverse.calls = 0;
    try { return fn(); } finally { inverse.fail = false; }
}

describe('ADR-026 4c-4 — a developed ring is never inverted', () => {
    it('a decal tessellates with the rail-pair inverse unavailable', () => {
        for (const axis of [new Vector3(0, 0, 1), new Vector3(0.31, -0.52, 0.79).normalize()]) {
            const { mesh, wall } = buildMonogonSolid({ center: new Vector3(3, -2, 1), axis, radius: 5, height: 8 });
            imprintDevelopedCircle(mesh, wall, [0, 0.45], 1.5);
            expect(validateMesh(mesh)).toEqual([]);
            const polys = withFailingInverse(() => tessellateMeshForBsp(mesh, 'A'));
            expect(inverse.calls).toBe(0);
            expect(validateMesh(assembleBrep(polys), '+1', { expectClosed: true })).toEqual([]);
        }
    }, 60_000);

    it('control: a drawn window on the same wall needs the inverse, and is refused without it', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 5, height: 8 });
        const R = 5;
        const at = (t: number, z: number) => new Vector3(R * Math.cos(t), R * Math.sin(t), z);
        const corners = [at(2, 3), at(2.6, 3), at(2.6, 5), at(2, 5)];
        const first = mesh.addVertex(corners[0]);
        let prev = first;
        for (let i = 1; i < 4; i++) prev = mesh.makeEdgeVertex(prev, corners[i]).vertex;
        mesh.makeFaceEdge(prev, first);
        const host = mesh.faces.get(wall.id)!;
        if (host.innerLoops.length === 0) {
            const pane = [...mesh.faces.values()].find((f) => f !== host && f.outerLoop?.twin?.face === host);
            if (pane) mesh.punchHole(host, pane.outerLoop!.twin!);
        }
        expect(host.innerLoops.length).toBe(1);
        expect(() => tessellateMeshForBsp(mesh, 'A')).not.toThrow();
        let caught: unknown = null;
        withFailingInverse(() => {
            try { tessellateMeshForBsp(mesh, 'A'); } catch (e) { caught = e; }
        });
        expect(inverse.calls).toBeGreaterThan(0);
        expect(caught).toBeInstanceOf(BooleanTessellationRejection);
        // The seam pass bails first on an un-invertible ring and the
        // strip then reports the closed band it cannot place.
        expect(['inner-loop-uv-inverse-failed', 'closed-band-wall'])
            .toContain((caught as BooleanTessellationRejection).reason);
    }, 60_000);
});
