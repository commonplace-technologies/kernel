/**
 * Plan 080 P7: a line from a point two touching shells both have (a corner
 * of a box standing on another, a point of an edge two boxes share) is
 * drawn on the shell whose face holds it, on an arrangement route. The
 * other shell's edges meet the line at that end only, so they are left as
 * they are and the shells stay apart.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { addOrientedCuboidShell } from '../half-edge/CuboidBuilder';
import { RADIAL_FRAMES, at, type RadialFrame } from '../half-edge/RadialFixtures.testutil';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';

afterEach(() => setEngineTally(null));

const RULES = { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkPlanarFlatness: true } as const;

/** A box from (x, 0, z), `w` wide, 1 deep and `h` high; its face ids. */
function addBox(mesh: HalfEdgeMesh, f: RadialFrame, x: number, z: number, w: number, h: number): Set<string> {
    const before = new Set(mesh.faces.keys());
    addOrientedCuboidShell(mesh, [at(f, x, 0, z), at(f, x + w, 0, z), at(f, x + w, 1, z), at(f, x, 1, z)], h * f.s);
    return new Set([...mesh.faces.keys()].filter((id) => !before.has(id)));
}

function drawRouted(mesh: HalfEdgeMesh, a: Vertex, b: Vertex): void {
    const events: string[] = [];
    setEngineTally((e) => events.push(e));
    sketchDrawSegment(mesh, a, b);
    setEngineTally(null);
    expect(events.filter((e) => e.startsWith('draw:'))).toEqual(['draw:routed']);
}

/** The vertices at one point, in the order they were made. */
const verticesAt = (mesh: HalfEdgeMesh, f: RadialFrame, x: number, y: number, z: number): Vertex[] =>
    [...mesh.vertices.values()].filter((v) => v.position.distanceTo(at(f, x, y, z)) < 1e-9 * f.s);

describe.each(Object.entries(RADIAL_FRAMES))('a line from a point two shells share (%s)', (_name, f) => {
    const stacked = () => {
        const mesh = new HalfEdgeMesh();
        const lower = addBox(mesh, f, 0, 0, 1, 1);
        const upper = addBox(mesh, f, 0, 1, 1, 1);
        return { mesh, lower, upper };
    };

    it.each([0, 1])('across the upper box\'s wall from the shared corner (vertex %i named)', (pick) => {
        const { mesh, lower } = stacked();
        drawRouted(mesh, verticesAt(mesh, f, 0, 0, 1)[pick], verticesAt(mesh, f, 1, 0, 2)[0]);
        expect(mesh.faces.size).toBe(13);
        expect([...lower].every((id) => mesh.getFaceVertices(mesh.faces.get(id)!).length === 4)).toBe(true);
        expect(mesh.vertices.size).toBe(16);
        expect(validateMesh(mesh, undefined, RULES)).toEqual([]);
    });

    it.each([0, 1])('across the face where the boxes touch: the box whose corners are named is divided (%i)', (pick) => {
        const { mesh, lower, upper } = stacked();
        const other = [upper, lower][pick];
        drawRouted(mesh, verticesAt(mesh, f, 0, 0, 1)[pick], verticesAt(mesh, f, 1, 1, 1)[pick]);
        expect(mesh.faces.size).toBe(13);
        expect([...other].every((id) => mesh.faces.has(id) && mesh.getFaceVertices(mesh.faces.get(id)!).length === 4)).toBe(true);
        expect(validateMesh(mesh, undefined, RULES)).toEqual([]);
    });

    it('from a point on an edge two boxes share, across the taller box\'s wall', () => {
        const mesh = new HalfEdgeMesh();
        const low = addBox(mesh, f, 0, 0, 1, 1);
        addBox(mesh, f, 1, 0, 1, 2);
        drawRouted(mesh, resolveDrawVertex(mesh, at(f, 1, 0, 0.5)), resolveDrawVertex(mesh, at(f, 2, 0, 1)));
        expect(mesh.faces.size).toBe(13);
        expect([...low].every((id) => mesh.getFaceVertices(mesh.faces.get(id)!).length === 4)).toBe(true);
        expect(validateMesh(mesh, undefined, RULES)).toEqual([]);
    });
});
