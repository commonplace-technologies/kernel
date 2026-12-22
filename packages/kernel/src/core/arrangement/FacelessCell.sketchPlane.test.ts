/**
 * Plan 080 P7: a plane holding a loop with no face, its face deleted (an
 * opening cut in a box's top by deleting a drawn pane). A rectangle drawn
 * beside it on the top used to send every side to the legacy draw: the
 * plane's adoption read the faceless cell as not its own. It keeps it
 * empty now, as it keeps a solid's footprint, and routes the rectangle.
 * (ArrangementFuzz3D, the shortest script that showed it.)
 */
import { afterEach, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';

afterEach(() => setEngineTally(null));

const TOL = 1e-9;

function rect(mesh: HalfEdgeMesh, x0: number, y0: number, x1: number, y1: number, z: number): void {
    const ps = [new Vector3(x0, y0, z), new Vector3(x1, y0, z), new Vector3(x1, y1, z), new Vector3(x0, y1, z)];
    const vs = ps.map((p) => mesh.findVertexAt(p, TOL) ?? mesh.addVertex(p));
    for (let k = 0; k < 4; k++) sketchDrawSegment(mesh, vs[k], vs[(k + 1) % 4]);
}

const onTop = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 2) < TOL));

it("a rectangle on a box's top beside an opening left by a deleted pane goes through the top's plane", () => {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(1, 1, 0), max: new Vector3(6, 5, 2) });
    rect(mesh, 4, 3, 5, 4, 2);
    const pane = onTop(mesh).find((f) => Math.abs(computeFaceSurfaceArea(mesh, f) - 1) < 1e-9)!;
    mesh.deleteEntities(new Set([pane.id]));
    expect(validateMesh(mesh)).toEqual([]);

    const events: string[] = [];
    setEngineTally((e) => events.push(e));
    rect(mesh, 2, 3, 3, 4, 2);
    expect(events.filter((e) => e.startsWith('draw:'))).toEqual(['draw:routed', 'draw:routed', 'draw:routed', 'draw:routed']);
    expect(validateMesh(mesh)).toEqual([]);
    // The top keeps its opening (20 − 1), and the new rectangle is a face of it.
    const top = onTop(mesh);
    expect(top.length).toBe(2);
    expect(top.reduce((s, f) => s + computeFaceSurfaceArea(mesh, f), 0)).toBeCloseTo(19, 9);
    expect(top.some((f) => Math.abs(computeFaceSurfaceArea(mesh, f) - 1) < 1e-9)).toBe(true);
});
