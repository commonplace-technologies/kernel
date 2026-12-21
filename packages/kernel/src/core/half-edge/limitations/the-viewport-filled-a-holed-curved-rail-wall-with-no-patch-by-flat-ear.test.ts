// Regression for docs/limitations/retired/the-viewport-filled-a-holed-curved-rail-wall-with-no-patch-by-flat-ear.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { type Face } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { cylinderWall, digonBand, surfaceAt, type Wall } from '../../bsp/TessellationGateway.hostPatch.testutil';
import { faceFillTriangles } from '../FaceFillTriangles';
import { OverlayFaceFill } from '../OverlayFaceFill';
import { loadHostPatchImpl } from '../HostPatchCore';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from '../MeshSurfaceTrimEdges';

// ─────────────────────────────────────────────────────────────────────
// A holed CURVED rail wall with no patch (a window whose pane was erased)
// was filled by the viewport's earcut-with-holes path (`emitViewportFaceFill`,
// ADR-006 H5): a flat triangulation of the dense boundary in one
// dominant-axis projection. On a curved band the interior was chorded, and on
// a CLOSED band (monogon cylinder / frustum), whose boundary projects onto
// itself, the wall collapsed. CLOSED 2026-09-24: the lazy grid fill
// (`HostPatch.viewportFill`) now carries every holed curved rail wall on its
// trimmed, seam-framed `(u, v)` grid, and the selection / hover highlights
// read the same fill. `OverlayFaceFill` (the hover flood) is the viewport's
// fill for a face, so it measures the viewport here without the renderer.
// Since 2026-12-21 `faceFillTriangles`, which every other reader of a
// face's fill reads, is the tessellation core's fill too.
describe('regression: the viewport fills a holed curved wall with no patch by flat earcut (erased pane) — CLOSED 2026-09-24', () => {
    beforeAll(async () => { await loadHostPatchImpl(); });

    function erased(wall: Wall, u0: number, u1: number, v0: number, v1: number): Face {
        const { mesh, host } = wall;
        const c = [surfaceAt(host, u0, v0), surfaceAt(host, u1, v0), surfaceAt(host, u1, v1), surfaceAt(host, u0, v1)];
        const verts = c.map((p) => mesh.addVertex(p));
        const before = new Set(mesh.faces.keys());
        for (let i = 0; i < 4; i++) {
            for (const s of sketchDrawSegment(mesh, verts[i], verts[(i + 1) % 4])) {
                retagEdgeAsSurfaceTrim(mesh, s, mesh.faces.get(host.id)!);
            }
        }
        const pane = [...mesh.faces.values()].filter((f) => !before.has(f.id));
        expect(pane.length).toBe(1);
        mesh.deleteEntities(new Set([pane[0].id]));
        expect(validateMesh(mesh)).toEqual([]);
        return mesh.faces.get(host.id)!;
    }
    function area(t: readonly number[]): number {
        const a = new Vector3(), b = new Vector3(), c = new Vector3();
        let s = 0;
        for (let i = 0; i + 8 < t.length; i += 9) {
            a.fromArray(t, i); b.fromArray(t, i + 3); c.fromArray(t, i + 6);
            s += b.sub(a).cross(c.sub(a)).length() / 2;
        }
        return s;
    }
    // Monogon cylinder R = 5, H = 6, window u ∈ [0.3, 0.45], v ∈ [0.3, 0.7]:
    // the wall is 2πRH less the opening's 0.15 · 2πR · 0.4 · H.
    const R = 5, H = 6;
    const expected = 2 * Math.PI * R * H * (1 - 0.15 * 0.4);

    const worstOff = (t: readonly number[], off: (p: Vector3) => number): number => {
        let worst = 0;
        for (let i = 0; i + 8 < t.length; i += 9) {
            const c = new Vector3((t[i] + t[i + 3] + t[i + 6]) / 3, (t[i + 1] + t[i + 4] + t[i + 7]) / 3, (t[i + 2] + t[i + 5] + t[i + 8]) / 3);
            worst = Math.max(worst, off(c));
        }
        return worst;
    };

    it('fills a holed monogon cylinder wall with its true area (the wall minus the opening)', () => {
        const wall = cylinderWall('c', R, H);
        const host = erased(wall, 0.3, 0.45, 0.3, 0.7);
        const view = new OverlayFaceFill().positions(wall.mesh, host, 0)!;
        expect(Math.abs(area(view) - expected)).toBeLessThan(0.02 * expected);
    });

    it('an open digon band is drawn ON the wall, not chorded off it', () => {
        const band = digonBand(R, H);
        const bandHost = erased(band, 0.3, 0.6, 0.3, 0.7);
        const view = new OverlayFaceFill().positions(band.mesh, bandHost, 0)!;
        expect(worstOff(view, band.offSurface)).toBeLessThan(0.01 * R);
    });

    it('every reader of a face\'s fill reads the same: the true area, on the wall', () => {
        const wall = cylinderWall('c', R, H);
        const host = erased(wall, 0.3, 0.45, 0.3, 0.7);
        expect(Math.abs(area(faceFillTriangles(wall.mesh, host)!) - expected)).toBeLessThan(0.02 * expected);
        const band = digonBand(R, H);
        const bandHost = erased(band, 0.3, 0.6, 0.3, 0.7);
        expect(worstOff(faceFillTriangles(band.mesh, bandHost)!, band.offSurface)).toBeLessThan(0.01 * R);
    });
});