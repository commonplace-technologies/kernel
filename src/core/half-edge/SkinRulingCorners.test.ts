/**
 * Skin (`loftBetweenEdges`) where a ruling meets topology already there:
 * found by fuzzing, three shapes of one defect (the quad
 * was wired by hand whatever stood at its corners, and the gate refused
 * the mesh it left).
 *
 *  - the rails share a corner: the ruling there would join a vertex to
 *    itself. No face (find 8, after an inset and a fold).
 *  - a ruling is already an edge: three or four free edges in a row. The
 *    free half threaded between the rails becomes the quad's side (an
 *    open box closes). Where a rail takes a new use, whose fresh corners
 *    hid the edge, the ruling takes a use of that edge too.
 *  - the fan sort files a new ruling in a neighboring face's sector (the
 *    quad laid over a panel of the sheet, or along a wire): no face, and
 *    the Skin step rolls back.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { collectRadialRing, loadRadialRing } from './RadialRingCore';
import { MeshHistory } from '../commands/MeshHistory';
import { skinStep } from '../verbs/skinVerb';

const EVERY_RULE = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
    checkRadialRing: true,
    checkComplexCounts: true,
} as const;

const TOL = 1e-9;

function vertexAt(mesh: HalfEdgeMesh, x: number, y: number, z: number): Vertex {
    const v = mesh.findVertexAt(new Vector3(x, y, z), TOL);
    if (!v) throw new Error(`no vertex at ${x},${y},${z}`);
    return v;
}

/** The half-edge from `a` to `b`, which must exist. */
function half(mesh: HalfEdgeMesh, a: [number, number, number], b: [number, number, number]): HalfEdge {
    const h = mesh.findHalfEdge(vertexAt(mesh, ...a), vertexAt(mesh, ...b));
    if (!h) throw new Error(`no edge ${a} -> ${b}`);
    return h;
}

/** The free half of the edge between `a` and `b`. */
function freeHalf(mesh: HalfEdgeMesh, a: [number, number, number], b: [number, number, number]): HalfEdge {
    const h = half(mesh, a, b);
    return h.face === null ? h : h.twin!;
}

/** A unit box with its top face taken off: an open box, four free edges round the opening. */
function openBox(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1) < TOL))!;
    mesh.deleteEntities(new Set([top.id]));
    expect(mesh.faces.size).toBe(5);
    return mesh;
}

const snapshot = (mesh: HalfEdgeMesh): string => JSON.stringify(mesh.toJSON());

describe('Skin where a ruling meets topology already there', () => {
    it('rails sharing a corner build no face and leave the mesh as it was', () => {
        const mesh = openBox();
        const before = snapshot(mesh);
        // Two free edges of the opening meeting at (1, 0, 1).
        const a = freeHalf(mesh, [0, 0, 1], [1, 0, 1]);
        const b = freeHalf(mesh, [1, 0, 1], [1, 1, 1]);
        expect(a.vertex === b.twin!.vertex || b.vertex === a.twin!.vertex).toBe(true);
        expect(mesh.loftBetweenEdges(a, b)).toBeNull();
        expect(snapshot(mesh)).toBe(before);
    });

    it('two wires both running into one vertex build no face and leave the mesh as it was', () => {
        // Found by fuzzing: two wires in a line, each picked pointing at the
        // vertex between them. The quad's corners there are one vertex.
        const mesh = new HalfEdgeMesh();
        const hub = mesh.addVertex(new Vector3(0, 1 / 3, 0));
        const { edge: toA } = mesh.makeEdgeVertex(hub, new Vector3(0.5, 0.5, -0.5));
        const { edge: toB } = mesh.makeEdgeVertex(hub, new Vector3(-1, 0, 1));
        const before = snapshot(mesh);
        const a = toA.twin!;
        const b = toB.twin!;
        expect(a.vertex).toBe(hub);
        expect(b.vertex).toBe(hub);
        expect(mesh.loftBetweenEdges(a, b)).toBeNull();
        // Both leaving the vertex reads the same.
        expect(mesh.loftBetweenEdges(toA, toB)).toBeNull();
        expect(snapshot(mesh)).toBe(before);
    });

    it('two opposite edges of an open box skin across the opening onto the two edges between them: the box closes', () => {
        const mesh = openBox();
        const edgesBefore = mesh.halfEdges.size;
        const a = freeHalf(mesh, [0, 0, 1], [1, 0, 1]);
        const b = freeHalf(mesh, [1, 1, 1], [0, 1, 1]);
        const face = mesh.loftBetweenEdges(a, b);
        expect(face).not.toBeNull();
        // Both rulings were edges already: no edge added.
        expect(mesh.halfEdges.size).toBe(edgesBefore);
        expect(mesh.faces.size).toBe(6);
        expect(mesh.getFaceHalfEdges(face!)).toHaveLength(4);
        expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
        expect(Math.abs(computeSignedVolume(mesh))).toBeCloseTo(1, 9);
    });

    it('Skin between two box edges whose ruling runs along a third: the ruling takes a use of that edge', async () => {
        await loadRadialRing();
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
        // Rail A along the bottom front edge, rail B up the back right
        // upright: the ruling from (2,0,0) to (2,2,0) is the box's bottom right edge.
        const a = half(mesh, [0, 0, 0], [2, 0, 0]);
        const b = half(mesh, [2, 2, 0], [2, 2, 2]);
        const along = half(mesh, [2, 0, 0], [2, 2, 0]);
        const edgesBefore = mesh.halfEdges.size;
        const face = mesh.loftBetweenEdges(a, b);
        expect(face).not.toBeNull();
        expect(mesh.faces.size).toBe(7);
        // Three uses: the two box faces and the skin; no second edge beside it.
        expect(collectRadialRing(along, mesh.loopWalkBound(), 'test')).toHaveLength(3);
        expect(mesh.findHalfEdge(vertexAt(mesh, 2, 0, 0), vertexAt(mesh, 2, 2, 0))).toBeTruthy();
        expect(mesh.halfEdges.size).toBe(edgesBefore + 8);
        expect(validateMesh(mesh, '+1', EVERY_RULE)).toEqual([]);
    });

    for (const [name, build] of [
        ['a skin along a wire from an open box to a second shell', alongWire],
        ['a skin laid over a panel of the sheet it starts on', overPanel],
    ] as const) {
        it(`${name} builds no face, and the Skin step leaves the mesh as it was`, async () => {
            await loadRadialRing();
            const { mesh, a, b } = build();
            expect(validateMesh(mesh, '+1', EVERY_RULE)).toEqual([]);
            const before = snapshot(mesh);
            const step = skinStep(new MeshHistory(), mesh, a, b);
            expect(step.committed).toBe(false);
            expect(step.rejected).toBe(true);
            expect(snapshot(mesh)).toBe(before);
        });
    }
});

/**
 * Rail A on an open box's opening, rail B an edge of a second shell (no
 * free side: it takes a new use), and a wire already joining rail A's
 * end to rail B's start, which the ruling would run along.
 */
function alongWire(): { mesh: HalfEdgeMesh; a: HalfEdge; b: HalfEdge } {
    const mesh = openBox();
    addCuboidShell(mesh, { min: new Vector3(3, 0, 0), max: new Vector3(4, 1, 1) });
    const a = freeHalf(mesh, [0, 1, 1], [0, 0, 1]);
    const wire = mesh.makeFaceEdge(vertexAt(mesh, 0, 0, 1), vertexAt(mesh, 3, 0, 1));
    expect(wire.face === null && wire.twin!.face === null).toBe(true);
    const b = half(mesh, [3, 0, 1], [3, 1, 1]);
    expect(b.face !== null && b.twin!.face !== null).toBe(true);
    return { mesh, a, b };
}

/**
 * A 3 × 1 sheet divided at x = 2: rail A along the small panel's bottom,
 * the big panel's bottom between, rail B up its left side. The ruling
 * from (0, 1) to (3, 0) runs over the big panel.
 */
function overPanel(): { mesh: HalfEdgeMesh; a: HalfEdge; b: HalfEdge } {
    const mesh = new HalfEdgeMesh();
    const pts = [[0, 0], [2, 0], [3, 0], [3, 1], [2, 1], [0, 1]].map(([x, y]) => new Vector3(x, y, 0));
    const v0 = mesh.addVertex(pts[0]);
    let prev = v0;
    for (const p of pts.slice(1)) prev = mesh.makeEdgeVertex(prev, p).vertex;
    expect(mesh.makeFaceEdge(prev, v0).face).not.toBeNull();
    mesh.makeFaceEdge(vertexAt(mesh, 2, 0, 0), vertexAt(mesh, 2, 1, 0));
    expect(mesh.faces.size).toBe(2);
    return { mesh, a: freeHalf(mesh, [3, 0, 0], [2, 0, 0]), b: freeHalf(mesh, [0, 0, 0], [0, 1, 0]) };
}
