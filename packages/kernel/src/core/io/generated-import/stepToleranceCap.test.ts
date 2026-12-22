/**
 * ADR-126 D2's cap on an imported gap, read whole: a box whose one corner
 * the file places off its edges by 2e-4 of the box's diagonal comes in
 * exact and closed, the gap carried as its edges' tolerance. Under the
 * earlier cap (1e-4) the faces at that corner came in as facets and the
 * body came in open (ABC 0007 00077139: a vertex 18 µm off its B-spline
 * in a part 76 mm across, 2.4e-4 of it).
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';
import '../../kernel';
import { addCuboidShell } from '../../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { validateMesh } from '../../half-edge/MeshValidator';
import { exportPlacements } from '../../../../../kernel-step/src/StepExporter';
import { readStepBodies } from './stepBodies';
import { meshOf } from '../../half-edge/ModelTable';
import { TOLERANCE_CAP_REL } from '../../math/tolerances/halfEdge';

/** The box written to STEP in millimeters, the vertex at its corner (2, 1, 3) moved `off` along x: off the box's y and z edges there. */
function boxWithStrayCorner(off: number): string {
    const box = new HalfEdgeMesh();
    addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 3) });
    const text = exportPlacements([{ mesh: box, world: new Matrix4() }], { projectName: 'box', author: '', timestamp: new Date(0), units: 'mm' }).text;
    // Only the points the corner's vertices stand on; the lines and planes keep theirs.
    const corner = new Set([...text.matchAll(/=VERTEX_POINT\('[^']*',#(\d+)\)/g)].map((m) => m[1]));
    return text.replace(/#(\d+)=CARTESIAN_POINT\('([^']*)',\(2000\.,1000\.,3000\.\)\)/g,
        (all, id: string, name: string) => (corner.has(id) ? `#${id}=CARTESIAN_POINT('${name}',(${2000 + 1000 * off},1000.,3000.))` : all));
}

describe('ADR-126 D2: an imported gap under the cap is carried, not faceted', () => {
    const diagonal = Math.hypot(2, 1, 3);

    it('a corner 2e-4 of the diagonal off its edges: one exact closed body', async () => {
        const off = 2e-4 * diagonal;
        expect(off).toBeLessThan(TOLERANCE_CAP_REL * diagonal);
        const text = boxWithStrayCorner(off);
        expect(text).toContain(`${2000 + 1000 * off}`);
        const read = await readStepBodies(new TextEncoder().encode(text));
        if (!read.ok) throw new Error(read.error.message);
        expect(read.bodies).toHaveLength(1);
        const { model, open } = read.bodies[0];
        const mesh = meshOf(model);
        expect(open).toBe(false);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(mesh.faces.size).toBe(6);
    });
});
