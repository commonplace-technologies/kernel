/**
 * A render follow-up — the `host-patch` session's grid emitter
 * (`HostPatch.ts`: the rail host around its patches, and each patch on
 * the host's frame) triangulates column by column.
 *
 * An earlier change moved the BSP gateway to `triangulateTrimmedByColumn`; the render
 * / compose path kept the clip-based `triangulateTrimmedUnitSquare`,
 * whose `earcut` fans a ring out to the domain's corners so almost every
 * coarse triangle is clipped into every column it crosses. Counts are
 * the whole render soup (`halfEdgeToMeshGL`), so they include the caps.
 *
 * | fixture (monogon R = 5, H = 8) | clip-based | per-column |
 * |---|---|---|
 * | decal wall (r = 1.5 at (0.3, 0.45)) | 13,654 | 592 |
 * | Q8 window pane                       | 12,460 | 524 |
 * | raised cap (the decal bumped 1.2)    | 13,772 | 796 |
 *
 * (528 and 652 until 2026-10-21: each curve is now chorded at 1e-3 of its
 * own size; the decal's rim, r = 1.5, at
 * 1.5e-3 where it was 5e-3.)
 *
 * The contracts the counts ride on (watertight, rim shared with the
 * patch, viewport fill = composer emission) are the other host-patch
 * suites'; this file re-checks watertightness so a lock can't be met by a
 * soup that leaks.
 */
import { beforeAll, describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { isEffectivelyPlanar } from './RuledSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { hasRails } from './FaceSurface';
import { loadHostPatchImpl } from './HostPatchCore';
import { tagWindowPanesAsHostPatch } from './WindowPaneHostPatch';
import { validateMesh } from './MeshValidator';
import { HOSTS, imprint, bump } from './DevelopedDiscBump.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

beforeAll(async () => { await loadHostPatchImpl(); });

function openDirectedEdges(tri: Uint32Array): number {
    const seen = new Map<string, number>();
    for (let i = 0; i < tri.length; i += 3) {
        for (const [a, b] of [[tri[i], tri[i + 1]], [tri[i + 1], tri[i + 2]], [tri[i + 2], tri[i]]]) {
            const k = `${a}|${b}`, rk = `${b}|${a}`;
            if (seen.get(rk)) seen.set(rk, seen.get(rk)! - 1);
            else seen.set(k, (seen.get(k) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const n of seen.values()) open += Math.abs(n);
    return open;
}

function soupTriangles(mesh: HalfEdgeMesh): number {
    expect(validateMesh(mesh)).toEqual([]);
    const tris = halfEdgeToMeshGL(mesh, 0).triVerts;
    expect(openDirectedEdges(tris)).toBe(0);
    return tris.length / 3;
}

function surfaceAt(host: Face, u: number, v: number): Vector3 {
    if (!hasRails(host.surface)) throw new Error('not a rail host');
    const [a] = sampleHalfEdgeAtParameters(host.surface.railA, [u]);
    const [b] = sampleHalfEdgeAtParameters(host.surface.railB, [1 - u]);
    return a.multiplyScalar(1 - v).addScaledVector(b, v);
}

describe('host-patch render emission is per-column', () => {
    const decal = HOSTS[0];

    it('decal wall', () => {
        const h = decal.make();
        imprint(h, decal.center, decal.r);
        // On the tessellation core since plan 2026-11-24 T3 (592 on the converter's own grid).
        expect(soupTriangles(h.mesh)).toBe(452);
    });

    it('Q8 window pane', () => {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 5, new Vector3(0, 0, 1));
        const bottom = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, 8);
        closeBottomFromNullFaceLoop(mesh, bottom);
        const host = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f))!;
        const c = [surfaceAt(host, 0.1, 0.2), surfaceAt(host, 0.25, 0.2), surfaceAt(host, 0.25, 0.6), surfaceAt(host, 0.1, 0.6)];
        const verts = c.map((p) => mesh.addVertex(p));
        const before = new Set(mesh.faces.keys());
        for (let i = 0; i < 4; i++) {
            for (const s of sketchDrawSegment(mesh, verts[i], verts[(i + 1) % 4])) {
                retagEdgeAsSurfaceTrim(mesh, s, mesh.faces.get(host.id)!);
            }
        }
        const pane = [...mesh.faces.values()].find((f) => !before.has(f.id))!;
        expect(tagWindowPanesAsHostPatch(mesh, host, [pane]).get(pane.id)).toBe('host-patch');
        expect(soupTriangles(mesh)).toBe(384); // 524 before T3
    });

    it('raised cap (4c-7)', () => {
        const h = decal.make();
        const { disc } = imprint(h, decal.center, decal.r);
        bump(h.mesh, disc, decal.d);
        expect(soupTriangles(h.mesh)).toBe(656); // 796 before T3
    });
});
