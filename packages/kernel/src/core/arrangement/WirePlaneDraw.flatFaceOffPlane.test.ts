/**
 * Plan 080 P7: a segment on a flat face that lies in another candidate
 * plane too. The diagonal of a box's top, corner to corner, lies in the
 * upright plane through the box's two vertical edges at those corners. The
 * top is out of that plane, and the draw used to give up on every plane
 * there and fall to the legacy draw. The top's own plane takes it now.
 * (ExactTopologyScaleFuzz seed 8593460, at scale 1.)
 */
import { afterEach, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';

afterEach(() => setEngineTally(null));

const corner = (mesh: HalfEdgeMesh, p: Vector3): Vertex =>
    [...mesh.vertices.values()].find((v) => v.position.distanceTo(p) < 1e-9)!;

it("a diagonal of a box's top across a wire in it goes through the top's plane", () => {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0.3, 0.2, 0), max: new Vector3(1.7, 1, 0.9) });
    sketchDrawSegment(mesh, mesh.addVertex(new Vector3(1.4, 0.9, 0.9)), mesh.addVertex(new Vector3(1.1, 0.5, 0.9)));
    expect(validateMesh(mesh)).toEqual([]);
    const faces = mesh.faces.size;

    const events: string[] = [];
    setEngineTally((e) => events.push(e));
    const drawn = sketchDrawSegment(mesh, corner(mesh, new Vector3(1.7, 0.2, 0.9)), corner(mesh, new Vector3(0.3, 1, 0.9)));
    expect(events).toContain('draw:routed');
    expect(events).not.toContain('draw:legacy');
    expect(validateMesh(mesh)).toEqual([]);
    // Split at the wire's crossing, the diagonal cuts the top in two.
    expect(drawn.length).toBe(2);
    expect(mesh.faces.size).toBe(faces + 1);
    const top = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 0.9) < 1e-9));
    expect(top.length).toBe(2);
    expect(top.reduce((s, f) => s + computeFaceSurfaceArea(mesh, f), 0)).toBeCloseTo(1.4 * 0.8, 9);
});
