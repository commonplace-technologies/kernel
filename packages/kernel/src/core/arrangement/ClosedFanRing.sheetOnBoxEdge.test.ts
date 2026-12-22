/**
 * Plan 080 P7: a sheet hinged on a box's upright edge, turned 20° in from
 * the box's side. At the box's top corner the sheet's top edge lies in the
 * plane of the box's top but runs out past the corner, outside the top.
 * The plane's arrangement used to read that edge as lying in the top and
 * leave the sheet's other sides to the legacy draw; it now places them.
 */
import { afterEach, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addOrientedCuboidShell } from '../half-edge/CuboidBuilder';
import { computeEulerPoincareCounts, validateMesh } from '../half-edge/MeshValidator';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawSegmentReport } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';

afterEach(() => setEngineTally(null));

it("a sheet on a box's upright edge, its top edge in the top's plane outside the top: every side through the plane", () => {
    const mesh = new HalfEdgeMesh();
    addOrientedCuboidShell(mesh, [new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 2, 0), new Vector3(0, 2, 0)], 2);
    const t = (20 * Math.PI) / 180;
    const dx = 1.2 * Math.sin(t), dy = -1.2 * Math.cos(t);
    const sheet = [new Vector3(2, 2, 0.5), new Vector3(2, 2, 2), new Vector3(2 + dx, 2 + dy, 2), new Vector3(2 + dx, 2 + dy, 0.5)];

    const events: string[] = [];
    setEngineTally((e) => events.push(e));
    for (let i = 0; i < sheet.length; i++) {
        const a = resolveDrawVertex(mesh, sheet[i]);
        const b = resolveDrawVertex(mesh, sheet[(i + 1) % sheet.length]);
        sketchDrawSegmentReport(mesh, a, b, { join: false });
    }
    // The last side closes the sheet on the box's edge; the two before it
    // leave the box's corner and the sheet's far corner.
    const draws = events.filter((e) => e.startsWith('draw:'));
    expect(draws.slice(1, 3)).toEqual(['draw:routed', 'draw:routed']);
    expect(validateMesh(mesh)).toEqual([]);
    expect(computeEulerPoincareCounts(mesh)).toMatchObject({ F: 7, C: 2 });
});
