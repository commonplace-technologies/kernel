/**
 * ADR-026 Q8 — `tagWindowPanesAsHostPatch`, the authoring hook that
 * re-kinds a curved-wall window pane `host-patch` (the Line tool gesture
 * itself is covered in a host test).
 *
 * The FIRST test runs before the lazy developed-arc chunk (rule 18) has
 * loaded — nothing in this file imports it statically — and pins the
 * fallback: the pane stays `planar`, and the load has been started.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { paneOnWallWires } from './WallPane.testutil';
import { validateMesh } from './MeshValidator';
import { hasRails } from './FaceSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { isEffectivelyPlanar } from './RuledSurface';
import { hostPatchImplOrNull, loadHostPatchImpl } from './HostPatchCore';
import { tagWindowPanesAsHostPatch } from './WindowPaneHostPatch';
import { kernelLine } from './KernelLine.testutil';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

function cylinder(): { mesh: HalfEdgeMesh; host: Face } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 5, new Vector3(0, 0, 1));
    const bottom = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 8);
    closeBottomFromNullFaceLoop(mesh, bottom);
    const host = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f))!;
    return { mesh, host };
}

function surfaceAt(host: Face, u: number, v: number): Vector3 {
    if (!hasRails(host.surface)) throw new Error('not a rail host');
    const [a] = sampleHalfEdgeAtParameters(host.surface.railA, [u]);
    const [b] = sampleHalfEdgeAtParameters(host.surface.railB, [1 - u]);
    return a.multiplyScalar(1 - v).addScaledVector(b, v);
}

/**
 * The Line tool's kernel calls, without the hook: returns the pane.
 * `ccw` walks the window counter-clockwise in `(u, v)`.
 */
function drawWindow(
    mesh: HalfEdgeMesh, host: Face, opts: { ccw: boolean; skipRetag?: number },
): Face {
    const w = { u0: 0.1, u1: 0.25, v0: 0.2, v1: 0.6 };
    const c = [surfaceAt(host, w.u0, w.v0), surfaceAt(host, w.u1, w.v0), surfaceAt(host, w.u1, w.v1), surfaceAt(host, w.u0, w.v1)];
    const order = opts.ccw ? [0, 1, 2, 3] : [0, 3, 2, 1];
    const verts = order.map((i) => mesh.addVertex(c[i]));
    const before = new Set(mesh.faces.keys());
    for (let i = 0; i < 4; i++) {
        const segs = kernelLine(mesh, verts[i], verts[(i + 1) % 4]);
        if (opts.skipRetag !== i) for (const s of segs) retagEdgeAsSurfaceTrim(mesh, s, mesh.faces.get(host.id)!);
    }
    // The arrangement, which fills the loop in the app, is not loaded here.
    expect(mesh.faces.size).toBe(before.size);
    return paneOnWallWires(mesh, host, verts);
}

/** Twice the signed area of the pane's corner ring in the host's `(u, v)`. */
function uvArea(mesh: HalfEdgeMesh, host: Face, pane: Face): number {
    const uv = mesh.getFaceVertices(pane, 'outer').map((v) => mesh.projectPointToRuledUV(v.position, host)!);
    let a = 0;
    for (let i = 0; i < uv.length; i++) {
        const p = uv[i];
        const q = uv[(i + 1) % uv.length];
        a += p.u * q.v - q.u * p.v;
    }
    return a;
}

describe('ADR-026 Q8 — tagWindowPanesAsHostPatch', () => {
    it('before rule 18 has loaded: the pane stays planar (never an unvalidated patch), and the load is started', async () => {
        expect(hostPatchImplOrNull()).toBeNull();
        const { mesh, host } = cylinder();
        const pane = drawWindow(mesh, host, { ccw: true });
        const verdicts = tagWindowPanesAsHostPatch(mesh, host, [pane]);
        expect(verdicts.get(pane.id)).toBe('not-loaded');
        expect(pane.surface.kind).toBe('planar');
        await loadHostPatchImpl();
        expect(hostPatchImplOrNull()).not.toBeNull();
    });

    it('a counter-clockwise pane is tagged in place', async () => {
        await loadHostPatchImpl();
        const { mesh, host } = cylinder();
        const pane = drawWindow(mesh, host, { ccw: true });
        const outer = pane.outerLoop;
        expect(tagWindowPanesAsHostPatch(mesh, host, [pane]).get(pane.id)).toBe('host-patch');
        expect(pane.surface).toEqual({ kind: 'host-patch', hostFaceId: host.id, offset: 0 });
        expect(pane.outerLoop).toBe(outer);
        expect(uvArea(mesh, host, pane)).toBeGreaterThan(0);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a pane drawn clockwise arrives wound like its host and is tagged in place', async () => {
        // Face detection winds an inscribed pane like its host whichever
        // way it was drawn (InscribedLoopOrientation), so there is nothing
        // left for the tagger to swap.
        await loadHostPatchImpl();
        const { mesh, host } = cylinder();
        const pane = drawWindow(mesh, host, { ccw: false });
        expect(uvArea(mesh, host, pane)).toBeGreaterThan(0);
        const outer = pane.outerLoop;
        const counts = [mesh.vertices.size, mesh.halfEdges.size, mesh.faces.size];
        expect(tagWindowPanesAsHostPatch(mesh, host, [pane]).get(pane.id)).toBe('host-patch');
        expect(pane.outerLoop).toBe(outer);
        expect(uvArea(mesh, host, pane)).toBeGreaterThan(0);
        expect([mesh.vertices.size, mesh.halfEdges.size, mesh.faces.size]).toEqual(counts);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('rule 18 refuses a pane with a straight chord that is not a ruling: it stays planar, untouched', async () => {
        await loadHostPatchImpl();
        const { mesh, host } = cylinder();
        // Skip the retag on the closing (horizontal) edge: it stays a chord.
        const pane = drawWindow(mesh, host, { ccw: false, skipRetag: 3 });
        const outer = pane.outerLoop;
        expect(tagWindowPanesAsHostPatch(mesh, host, [pane]).get(pane.id)).toBe('rule-18');
        expect(pane.surface.kind).toBe('planar');
        expect(pane.outerLoop).toBe(outer);
    });

    it('the host itself and a face with no trim on the host (the cap) are left alone', async () => {
        await loadHostPatchImpl();
        const { mesh, host } = cylinder();
        const pane = drawWindow(mesh, host, { ccw: true });
        const cap = [...mesh.faces.values()].find((f) => f !== pane && f.id !== host.id)!;
        const verdicts = tagWindowPanesAsHostPatch(mesh, host, [cap, host]);
        expect(verdicts.get(cap.id)).toBe('no-trim');
        expect(verdicts.get(host.id)).toBe('not-a-candidate');
        expect(cap.surface.kind).toBe('planar');
    });
});
