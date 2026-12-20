/**
 * ADR-110 D3 (decision 2026-10-24) — a sheet drawn through a ground
 * face, half above and half below, along a line dividing the ground: the
 * second half lands between the ground's two faces on the side opposite
 * the first, so the ground's use would no longer pair faces radially next
 * to each other. The faces on the edge pair again (`addEdgeUse`) instead
 * of the half being refused (`overlapping-use`): each half folds
 * onto the ground face it runs against, and a face left without a partner
 * keeps a free half. Either half first, either winding of the lower half;
 * three frames.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { collectRadialRing } from './RadialRingCore';
import { RADIAL_FRAMES, addQuadSheet, at, halfFromTo, joinUse, vertexAt, type RadialFrame } from './RadialFixtures.testutil';

const EVERY_RULE = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
    checkRadialRing: true,
    checkComplexCounts: true,
} as const;

/** The ground [−2, 2]² divided along x = 0: two faces on the edge A = (0, −2), B = (0, 2). */
function dividedGround(f: RadialFrame): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const [p0, a, b, p3, q1, q2] = [[-2, -2], [0, -2], [0, 2], [-2, 2], [2, -2], [2, 2]]
        .map(([x, y]) => mesh.addVertex(at(f, x, y, 0)));
    for (const [u, v] of [[p0, a], [a, b], [b, p3], [p3, p0], [a, q1], [q1, q2], [q2, b]] as const) mesh.makeFaceEdge(u, v);
    if (mesh.faces.size !== 2) throw new Error(`the ground made ${mesh.faces.size} faces`);
    return mesh;
}

/** Half of the sheet on x = 0, reaching to height `z` (negative: below), joined onto AB. */
function half(mesh: HalfEdgeMesh, f: RadialFrame, z: number, flip: boolean): Face {
    const a = vertexAt(mesh, at(f, 0, -2, 0));
    const b = vertexAt(mesh, at(f, 0, 2, 0));
    const corners = [at(f, 0, -2, 0), at(f, 0, 2, 0), at(f, 0, 2, z), at(f, 0, -2, z)];
    const { face, vs } = addQuadSheet(mesh, flip ? [...corners].reverse() : corners);
    const copy = flip ? halfFromTo(mesh, vs[3], vs[2]) : halfFromTo(mesh, vs[0], vs[1]);
    joinUse(mesh, halfFromTo(mesh, a, b), copy);
    return face;
}

function ringOf(mesh: HalfEdgeMesh, f: RadialFrame): HalfEdge[] {
    const target = halfFromTo(mesh, vertexAt(mesh, at(f, 0, -2, 0)), vertexAt(mesh, at(f, 0, 2, 0)));
    return collectRadialRing(target, mesh.loopWalkBound(), 'test');
}

for (const [frame, f] of Object.entries(RADIAL_FRAMES)) {
    describe(frame, () => {
        for (const [what, first, second] of [['above, then below', 1, -1], ['below, then above', -1, 1]] as const) {
            for (const flip of [false, true]) {
                it(`${what}${flip ? ', the lower half wound the other way' : ''}: both halves join the edge`, () => {
                    const mesh = dividedGround(f);
                    const ground = new Set(mesh.faces.values());
                    half(mesh, f, first, first < 0 && flip);
                    expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
                    half(mesh, f, second, second < 0 && flip);
                    expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
                    expect(mesh.faces.size).toBe(4);
                    // One edge, its four faces in the ring; every use pairs
                    // faces radially next to each other, opposite ways.
                    const ring = ringOf(mesh, f);
                    expect(ring.map((h) => h.face).filter(Boolean)).toHaveLength(4);
                    const n = ring.length;
                    for (let i = 0; i < n; i++) {
                        const j = ring.indexOf(ring[i].twin!);
                        if (j < 0) { expect(ring[i].twin!.face).toBeNull(); continue; }
                        expect((i + 1) % n === j || (j + 1) % n === i).toBe(true);
                        expect(ring[i].vertex).toBe(ring[j].twin!.vertex);
                    }
                    // The ground's two faces are no longer one use: each half
                    // that can folds onto a ground face.
                    const groundHalves = ring.filter((h) => ground.has(h.face!));
                    expect(groundHalves[0].twin).not.toBe(groundHalves[1]);
                    // Just the edge's four ends and the halves' four corners.
                    expect(mesh.vertices.size).toBe(10);
                });
            }
        }
    });
}
