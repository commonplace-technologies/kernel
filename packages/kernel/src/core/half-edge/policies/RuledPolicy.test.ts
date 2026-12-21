/**
 * ADR-043 Phase A — tests for the `ruled` face-kind policy.
 *
 * Each test constructs a ruled face (a cuboid side face — bilinear
 * blend of two parallel rails of vertical edges), builds a
 * `TopologyEdit`, calls `analyzeEditOnFace`, and asserts the
 * verdict + the `brokenInvariants` shape + the `resultKind`.
 *
 * The cuboid is the natural test vehicle: every side face is already
 * `kind: 'ruled'` (ADR-003 — all quads are ruled; flat is the
 * degenerate case). Top and bottom faces are also ruled by default;
 * we use them for the merge-across-ruling-edge test.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import type { Face, HalfEdge, Vertex } from '../HalfEdgeMesh';
import { addCuboidShell } from '../CuboidBuilder';
import { analyzeEditOnFace } from '../FaceKindInvariantPolicy';
import { RULED_POLICY } from './RuledPolicy';
import { isRuledSurface } from '../FaceSurface';

/**
 * Build a unit cuboid; return the mesh and the side face whose
 * centroid is at `(0.5, 0, 0.5)` (the −Y side face). All cuboid
 * side faces are ruled quads with parallel vertical rulings.
 */
function makeUnitCuboidAndSide(): { mesh: HalfEdgeMesh; side: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    let sideFace: Face | null = null;
    for (const face of mesh.faces.values()) {
        const centroid = new Vector3();
        let n = 0;
        let h = face.outerLoop!;
        do { centroid.add(h.vertex.position); n++; h = h.next!; } while (h !== face.outerLoop);
        centroid.divideScalar(n);
        if (Math.abs(centroid.y - 0) < 1e-9 && Math.abs(centroid.x - 0.5) < 1e-9) {
            sideFace = face;
            break;
        }
    }
    if (!sideFace) throw new Error('no -Y side face found');
    return { mesh, side: sideFace };
}

/** Collect the four outer-loop vertices of a face. */
function corners(face: Face): Vertex[] {
    const out: Vertex[] = [];
    let h = face.outerLoop!;
    do { out.push(h.vertex); h = h.next!; } while (h !== face.outerLoop);
    return out;
}

/** Collect the four outer-loop half-edges of a face. */
function edges(face: Face): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h = face.outerLoop!;
    do { out.push(h); h = h.next!; } while (h !== face.outerLoop);
    return out;
}

describe('RuledPolicy — dispatcher metadata', () => {
    it('reports its own face kind', () => {
        expect(RULED_POLICY.kind).toBe('ruled');
    });
});

describe('RuledPolicy — translate-vertex', () => {
    it('permits a rail endpoint translation', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        // Pick a vertex on the side face — every corner of a cuboid
        // side IS a rail endpoint.
        const cornerVerts = corners(side);
        const result = analyzeEditOnFace(
            side,
            { kind: 'translate-vertex', vertex: cornerVerts[0], delta: new Vector3(0, 0, 0.5) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
        expect(result.resultKind).toBe('ruled');
    });

    it('permits when the vertex is not on the face', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        // Find a vertex on the opposite (+Y) side that's NOT shared
        // with this face.
        const otherVertex = Array.from(mesh.vertices.values()).find(
            (v) => v.position.y === 1,
        )!;
        const result = analyzeEditOnFace(
            side,
            { kind: 'translate-vertex', vertex: otherVertex, delta: new Vector3(0, 0, 0.5) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
    });
});

describe('RuledPolicy — translate-edge', () => {
    it('permits a rail edge translation', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        const edge = side.outerLoop!;
        const result = analyzeEditOnFace(
            side,
            { kind: 'translate-edge', edge, delta: new Vector3(0, 0, 0.2) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
    });

    it('permits when the edge is not on the face', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        // Find an edge whose face is NOT `side`. Walk a known
        // distinct face's loop.
        let otherEdge: HalfEdge | null = null;
        for (const f of mesh.faces.values()) {
            if (f === side) continue;
            otherEdge = f.outerLoop;
            if (otherEdge) break;
        }
        const result = analyzeEditOnFace(
            side,
            { kind: 'translate-edge', edge: otherEdge!, delta: new Vector3(0, 0, 0.2) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
    });
});

describe('RuledPolicy — translate-face / rotate-face', () => {
    it('permits a rigid translation', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        const result = analyzeEditOnFace(
            side,
            { kind: 'translate-face', face: side, delta: new Vector3(2, 3, 4) },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.resultKind).toBe('ruled');
    });

    it('permits a rigid rotation', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        const result = analyzeEditOnFace(
            side,
            {
                kind: 'rotate-face',
                face: side,
                axis: new Vector3(0, 0, 1),
                pivot: new Vector3(0, 0, 0),
                angle: Math.PI / 6,
            },
            mesh,
        );
        expect(result.permitted).toBe('permit');
    });
});

describe('RuledPolicy — split-face-by-edge', () => {
    it('permits a rail-A-to-rail-B split', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        if (!isRuledSurface(side.surface)) throw new Error('expected ruled');
        const { railA, railB } = side.surface;
        // Rail endpoints: railA's two vertices and railB's two
        // vertices. A clean rail-A-to-rail-B split picks one from
        // each rail.
        const fromV = railA.vertex;
        const toV = railB.vertex;
        const result = analyzeEditOnFace(
            side,
            { kind: 'split-face-by-edge', face: side, fromV, toV },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
        expect(result.resultKind).toBe('ruled');
    });

    it('rejects a same-rail split (degenerate sliver)', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        if (!isRuledSurface(side.surface)) throw new Error('expected ruled');
        const { railA } = side.surface;
        // Both endpoints on rail A — a degenerate sliver split.
        const fromV = railA.vertex;
        const toV = railA.twin!.vertex;
        const result = analyzeEditOnFace(
            side,
            { kind: 'split-face-by-edge', face: side, fromV, toV },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants).toHaveLength(1);
        expect(result.brokenInvariants[0].invariant).toBe('bilinear-ruled');
        expect(result.brokenInvariants[0].severity).toBe('error');
    });

    it('confirms a mixed-endpoint split (rail vs non-rail)', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        if (!isRuledSurface(side.surface)) throw new Error('expected ruled');
        // Build a synthetic Vertex NOT on any rail; introduce via
        // direct mesh manipulation for the test.
        const synthetic = mesh.addVertex(new Vector3(0.5, 0, 0.5));
        const railA = side.surface.railA;
        const result = analyzeEditOnFace(
            side,
            { kind: 'split-face-by-edge', face: side, fromV: railA.vertex, toV: synthetic },
            mesh,
        );
        expect(result.permitted).toBe('confirm');
        expect(result.brokenInvariants).toHaveLength(1);
        expect(result.brokenInvariants[0].invariant).toBe('boundary-edge-curve-consistency');
        const ids = result.proposals!.map((p) => p.id);
        expect(ids).toContain('split-with-new-rulings');
    });
});

describe('RuledPolicy — merge-faces-across-edge', () => {
    it('permits merge across a ruling edge with another ruled face', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        if (!isRuledSurface(side.surface)) throw new Error('expected ruled');
        const { railA, railB } = side.surface;
        // Find a boundary edge that is neither railA nor railB; that
        // is a ruling edge. The cuboid's neighbor across a ruling is
        // another ruled face.
        let rulingEdge: HalfEdge | null = null;
        for (const e of edges(side)) {
            if (e !== railA && e !== railB && e !== railA.twin && e !== railB.twin) {
                rulingEdge = e;
                break;
            }
        }
        if (!rulingEdge) throw new Error('no ruling edge found');
        const result = analyzeEditOnFace(
            side,
            { kind: 'merge-faces-across-edge', edge: rulingEdge },
            mesh,
        );
        expect(result.permitted).toBe('permit');
        expect(result.brokenInvariants).toHaveLength(0);
    });

    it('rejects merge across a rail edge', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        if (!isRuledSurface(side.surface)) throw new Error('expected ruled');
        const result = analyzeEditOnFace(
            side,
            { kind: 'merge-faces-across-edge', edge: side.surface.railA },
            mesh,
        );
        expect(result.permitted).toBe('reject');
        expect(result.brokenInvariants).toHaveLength(1);
        expect(result.brokenInvariants[0].invariant).toBe('bilinear-ruled');
    });

    it('confirms merge when neighbor is not ruled', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        if (!isRuledSurface(side.surface)) throw new Error('expected ruled');
        // Re-tag a neighbor as planar to test the kind-mismatch
        // path. Walk the ruling edge and find its twin's face.
        const { railA, railB } = side.surface;
        let rulingEdge: HalfEdge | null = null;
        for (const e of edges(side)) {
            if (e !== railA && e !== railB && e !== railA.twin && e !== railB.twin) {
                rulingEdge = e;
                break;
            }
        }
        const neighbor = rulingEdge!.twin!.face!;
        neighbor.surface = { kind: 'planar' };
        const result = analyzeEditOnFace(
            side,
            { kind: 'merge-faces-across-edge', edge: rulingEdge! },
            mesh,
        );
        expect(result.permitted).toBe('confirm');
        expect(result.brokenInvariants).toHaveLength(1);
        expect(result.brokenInvariants[0].invariant).toBe('bilinear-ruled');
    });
});

describe('RuledPolicy — delete-edge / collapse-edge / split-by-loop', () => {
    it('permits delete-edge', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        const result = analyzeEditOnFace(
            side,
            { kind: 'delete-edge', edge: side.outerLoop! },
            mesh,
        );
        expect(result.permitted).toBe('permit');
    });

    it('permits collapse-edge', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        const result = analyzeEditOnFace(
            side,
            { kind: 'collapse-edge', edge: side.outerLoop! },
            mesh,
        );
        expect(result.permitted).toBe('permit');
    });

    it('permits split-by-loop (inner trim)', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        const result = analyzeEditOnFace(
            side,
            { kind: 'split-face-by-loop', face: side, innerLoopVertices: [] },
            mesh,
        );
        expect(result.permitted).toBe('permit');
    });
});

describe('RuledPolicy — userExplanation is never empty', () => {
    it('produces non-empty userExplanation across all edit kinds', () => {
        const { mesh, side } = makeUnitCuboidAndSide();
        const corner = corners(side)[0];
        const edge = side.outerLoop!;
        const allEdits: Array<Parameters<typeof analyzeEditOnFace>[1]> = [
            { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0, 0, 0.1) },
            { kind: 'translate-edge', edge, delta: new Vector3(0.1, 0, 0) },
            { kind: 'translate-face', face: side, delta: new Vector3(1, 0, 0) },
            { kind: 'rotate-face', face: side, axis: new Vector3(0, 0, 1), pivot: new Vector3(0, 0, 0), angle: 0.1 },
            { kind: 'split-face-by-loop', face: side, innerLoopVertices: [] },
            { kind: 'delete-edge', edge },
            { kind: 'collapse-edge', edge },
        ];
        for (const ed of allEdits) {
            const result = analyzeEditOnFace(side, ed, mesh);
            expect(result.userExplanation.length).toBeGreaterThan(0);
        }
    });
});
