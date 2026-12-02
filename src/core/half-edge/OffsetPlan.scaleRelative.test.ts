/**
 * ADR-083 Phase 2, Wave 1 — `OffsetPlan`'s raw-Newell degeneracy floor
 * (`paneWallDepth`, the depth behind a window on a curved wall) is Family
 * 5's deriver on the pane's own extent, `1e-12` at unit extent as before;
 * the unit-or-zero sentinel tests on `offsetFaceNormal` keep their
 * dimensionless constant.
 *
 * Before: a pane under ~5e-7 in area (any window on a 2 mm cylinder) read
 * as degenerate, its wall depth as infinite, and a push through the wall
 * planned a recess instead of a through-cut.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadHostPatchImpl } from './HostPatchCore';
import { loadKernel } from '../kernelLoad';
import { cylinderWall, surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { planOffset } from './OffsetPlan';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

beforeAll(async () => { await loadHostPatchImpl(); await loadKernel(); }, 30_000);

/** A narrow window (a fortieth of the way round, 0.3 of the height) on a cylinder of radius `s`. */
function windowOn(s: number) {
    const mesh = new HalfEdgeMesh();
    const w = cylinderWall('window', s, 1.6 * s);
    mesh.fromJSON(w.mesh.toJSON());
    const host = mesh.faces.get(w.host.id)!;
    const uv = [[0.125, 0.3], [0.15, 0.3], [0.15, 0.6], [0.125, 0.6]];
    const corners = uv.map(([u, v]) => mesh.addVertex(surfaceAt(host, u, v)));
    const drawn: HalfEdge[] = [];
    for (let i = 0; i < 4; i++) {
        const segs = sketchDrawSegment(mesh, corners[i], corners[(i + 1) % 4]);
        for (const seg of segs) retagEdgeAsSurfaceTrim(mesh, seg, mesh.faces.get(host.id)!);
        drawn.push(...segs);
    }
    const pane = [...mesh.faces.values()].find((f) => f.id !== host.id
        && mesh.getFaceHalfEdges(f).some((h) => drawn.includes(h) || drawn.includes(h.twin!)))!;
    pane.surface = { kind: 'host-patch', hostFaceId: host.id, offset: 0 };
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return { mesh, pane };
}

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('a window on a curved wall at %s scale plans as at unit scale', (_label, s) => {
    it('pushed past the far side it is a through-cut', () => {
        const { mesh, pane } = windowOn(s);
        expect(planOffset(mesh, pane, -2.2 * s).kind).toBe('through-cut');
    });

    it('pushed a little way in it is a recess', () => {
        const { mesh, pane } = windowOn(s);
        expect(planOffset(mesh, pane, -0.2 * s).kind).toBe('sub-region-bump');
    });
});
