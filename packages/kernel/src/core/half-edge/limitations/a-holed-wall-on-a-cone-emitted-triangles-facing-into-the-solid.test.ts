// Regression for docs/limitations/retired/a-holed-wall-on-a-cone-emitted-triangles-facing-into-the-solid.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { tessellateMeshForBsp } from '../../bsp/TessellationGateway';
import { buildBspTree, classifyPointAgainstBspTree } from '../../bsp/BspTree';
import { frustumWall } from '../../bsp/TessellationGateway.hostPatch.testutil';
import { loadHostPatchImpl } from '../HostPatchCore';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';

// ---------------------------------------------------------------------------
// A holed wall on a cone emitted triangles facing into the solid — CLOSED 2026-10-01
// ---------------------------------------------------------------------------
describe('regression: a holed frustum wall emitted polygons facing into the solid (found by ADR-026 §G slice 4a) — CLOSED 2026-10-01', () => {
    beforeAll(async () => {
        await loadHostPatchImpl();
    });

    // Frustum R = 5, H = 8, top 0.6 of the base: the true outward normal.
    const outward = (p: Vector3) => {
        const rad = Math.hypot(p.x, p.y);
        return new Vector3((p.x / rad) * 8, (p.y / rad) * 8, 2).normalize();
    };

    // Each placement had 1–2 polygons facing in, and a point 0.001 under
    // one of them classified `out`, before the holed-strip and host-patch
    // emitters took the facing triangulation under the column taper.
    for (const r of [0.8, 1.2, 1.6]) {
        it(`decal r = ${r}: every wall polygon faces out, and the tree reads the solid behind it`, () => {
            const w = frustumWall(5, 8, 0.6);
            const { disc } = imprintDevelopedCircle(w.mesh, w.host, [0.30274, 0.5], r);
            const polys = tessellateMeshForBsp(w.mesh, 'A');
            const tree = buildBspTree(polys)!;
            let seen = 0;
            for (const q of polys) {
                const id = q.sourceFace?.faceId;
                if (id !== w.host.id && id !== disc.id) continue;
                seen++;
                const c = q.vertices.reduce((sum, v) => sum.add(v), new Vector3()).divideScalar(3);
                const n = outward(c);
                expect(q.normal.dot(n)).toBeGreaterThan(0);
                expect(classifyPointAgainstBspTree(c.clone().addScaledVector(n, -1e-3), tree)).toBe('in');
                expect(classifyPointAgainstBspTree(c.clone().addScaledVector(n, 1e-3), tree)).toBe('out');
            }
            expect(seen).toBeGreaterThan(200);
        });
    }
});