/**
 * ADR-080 — a window drawn on a curved wall is cut in the wall's (u, v)
 * arrangement (`tryHostArrangementDraw`, plan
 *  080), not by the legacy cutter's
 * face detection on the straight chords.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { sketchDrawSegment, legacyRoute } from './ArrangementFaceSync';
import { cylinderWall, frustumWall, surfaceAt, type Wall } from '../bsp/TessellationGateway.hostPatch.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });
afterEach(() => { vi.restoreAllMocks(); });

const walls: [string, () => Wall][] = [
    ['a cylinder', () => cylinderWall('cylinder', 2, 4)],
    ['a frustum', () => frustumWall(2, 4, 0.6)],
    ['a cylinder at building scale', () => cylinderWall('building', 40, 30)],
];

describe('a window drawn on a curved wall', () => {
    it.each(walls)('on %s closes into a pane in the wall, with no legacy draw', (_name, make) => {
        const { mesh, host } = make();
        const corners: Vertex[] = ([[0.2, 0.3], [0.2, 0.7], [0.35, 0.7], [0.35, 0.3]] as const)
            .map(([u, v]) => mesh.addVertex(surfaceAt(host, u, v)));
        const spy = vi.spyOn(legacyRoute, 'draw');
        const faces = mesh.faces.size;
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, corners[i], corners[(i + 1) % 4]);
        expect(spy).not.toHaveBeenCalled();
        expect(mesh.faces.size).toBe(faces + 1);
        expect(host.innerLoops).toHaveLength(1);
        const pane = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => corners.includes(v)))!;
        expect(pane).toBeDefined();
        expect(mesh.getFaceHalfEdges(pane).every((h) => h.twin!.face === host)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
