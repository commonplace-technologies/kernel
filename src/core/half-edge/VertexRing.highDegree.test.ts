/**
 * A valid vertex of very high degree. The ring walks over detached wires used to stop after a
 * fixed 4096 steps, treating that many wires at one vertex as corruption;
 * their bound is now the ring's own length, and a ring that does not
 * close is found by the walk circling (`RingLap`), not by a count.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addCuboidShell } from './CuboidBuilder';
import {
    collectVertexRing,
    collectWholeVertexRing,
    isDetachedWire,
    removeFromRing,
    threadedSuccessor,
    VertexRingCorruption,
} from './VertexRing';
import { largestEdgeTolerance } from './ToleranceOps';
import { loadEditLane } from './EditLane';

beforeAll(async () => { await loadEditLane(); });

/** Past the old fixed stop. */
const WIRES = 4200;

/**
 * A unit box with `n` wires out of its (1, 1, 1) corner, fanned over the
 * outside octant. The first is drawn (`makeEdgeVertex`, which sorts the
 * fan); the rest are spliced into the ring right after it, as the sort
 * places a wire in the same gap, so building the fan is O(n) rather than
 * n sorts of a growing fan. The validator checks the result.
 */
function boxWithManyWires(n: number): { mesh: HalfEdgeMesh; corner: Vertex } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const corner = [...mesh.vertices.values()].find((v) => v.position.distanceTo(new Vector3(1, 1, 1)) < 1e-9)!;
    // Golden-angle spiral over the outward octant: distinct directions, none in a face's plane.
    const tip = (i: number): Vector3 => {
        const z = 0.1 + 0.8 * ((i + 0.5) / n);
        const r = Math.sqrt(1 - z * z);
        const t = 0.1 + ((i * 2.399963229728653) % (Math.PI / 2 - 0.2));
        return new Vector3(1 + r * Math.cos(t), 1 + r * Math.sin(t), 1 + z);
    };
    const first = mesh.makeEdgeVertex(corner, tip(0)).edge;
    for (let i = 1; i < n; i++) {
        const v = mesh.addVertex(tip(i));
        const { h1, h2 } = mesh.createHalfEdgePair(corner, v);
        h1.rotationNext = first.rotationNext;
        first.rotationNext = h1;
        v.halfEdge = h2;
        h2.rotationNext = h2;
    }
    return { mesh, corner };
}

describe('a vertex with more than 4096 detached wires', () => {
    let mesh: HalfEdgeMesh;
    let corner: Vertex;
    let ring: HalfEdge[];
    beforeAll(() => {
        ({ mesh, corner } = boxWithManyWires(WIRES));
        ring = collectVertexRing(corner, mesh.loopWalkBound(), 'test');
    });

    it('is a valid ring, walked to its end', () => {
        expect(ring).toHaveLength(WIRES + 3);
        expect(collectWholeVertexRing(corner, 'test')).toEqual(ring);
        expect(ring.filter(isDetachedWire)).toHaveLength(WIRES);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('steps over every detached wire to the threaded successor', () => {
        // The longest run of detached wires after a threaded member.
        let longest = 0;
        for (const h of ring) {
            if (isDetachedWire(h)) continue;
            let run = 0;
            for (let r = h.rotationNext!; isDetachedWire(r); r = r.rotationNext!) run++;
            longest = Math.max(longest, run);
            expect(threadedSuccessor(h)).toBe(h.twin!.next);
        }
        expect(longest).toBeGreaterThan(4096);
    });

    it('reads every edge at the vertex', () => {
        const last = ring.filter(isDetachedWire).at(-1)!;
        last.tol = 1e-3;
        expect(largestEdgeTolerance(corner)).toBe(1e-3);
        delete last.tol;
    });
});

describe('a ring that does not close', () => {
    /** The corner's detached wires made to circle among themselves, never back to the box's half-edges. */
    function rho(): { corner: Vertex; threaded: HalfEdge; wires: HalfEdge[] } {
        const { mesh, corner } = boxWithManyWires(8);
        const ring = collectVertexRing(corner, mesh.loopWalkBound(), 'test');
        const threaded = ring.find((h) => !isDetachedWire(h) && isDetachedWire(h.rotationNext!))!;
        const wires: HalfEdge[] = [];
        for (let r = threaded.rotationNext!; isDetachedWire(r); r = r.rotationNext!) wires.push(r);
        wires.at(-1)!.rotationNext = wires[1];
        return { corner, threaded, wires };
    }

    it('is found by the walk circling, not by a step count', () => {
        const { corner, threaded, wires } = rho();
        expect(threadedSuccessor(threaded)).toBeNull();
        expect(removeFromRing(threaded)).toBeNull();
        expect(() => collectWholeVertexRing(corner, 'test', wires[0])).toThrow(VertexRingCorruption);
        expect(() => collectWholeVertexRing(corner, 'test', threaded)).toThrow(VertexRingCorruption);
        expect(Number.isFinite(largestEdgeTolerance(corner))).toBe(true);
    });
});
