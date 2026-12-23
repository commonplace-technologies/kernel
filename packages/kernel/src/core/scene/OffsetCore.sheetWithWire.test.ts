/**
 * A push on a loose flat face that has a line hanging from its outline
 * (from a corner, or from a point along an edge) makes a slab either way.
 * Pushed against the face's facing direction, the new shell is turned
 * inside out to face outward (`reverseFaceWindingByComponent`); the ring
 * of edges round the vertex the line hangs from must turn with it, the
 * line staying between the same two edges (fuzz hunt bucket 9469d959f3).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { isDetachedWire } from '../half-edge/VertexRing';
import { loadKernel } from '../kernelLoad';
import { draw, offset } from '../../kernel';

type P = [number, number, number];
const SQUARE: P[] = [[-0.5, -0.5, 0], [0.5, -0.5, 0], [0.5, 0.5, 0], [-0.5, 0.5, 0]];

/**
 * Each line, and the side (z) on which it runs up or down. A line on the
 * slab's side, along its wall or its corner, becomes an edge of the slab;
 * any other stays a loose line. `0`: in the face's plane, never on the slab.
 */
const LINES: [string, P[], number][] = [
    ['from an edge, upward', [[0, -0.5, 0], [0, -0.5, 0.5]], 1],
    ['from an edge, downward', [[0, -0.5, 0], [0, -0.5, -0.5]], -1],
    ['from an edge, outward in its plane', [[0, -0.5, 0], [0, -1, 0]], 0],
    ['from an edge, slanting over the face', [[0, -0.5, 0], [0, 0, 1]], 0],
    ['from a corner, upward', [[-0.5, -0.5, 0], [-0.5, -0.5, 0.5]], 1],
    ['from a corner, outward in its plane', [[-0.5, -0.5, 0], [-1, -1, 0]], 0],
];

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('Offset (push) — a loose flat face with a line hanging from its outline', () => {
    describe.each(LINES)('a line %s', (_, line, side) => {
        it.each([0.5, -0.5])('pushed by %d: a slab, the line kept loose', async (distance) => {
            const mesh = new HalfEdgeMesh();
            const ctx = meshVerbContext(mesh);
            expect((await draw.rectangle(ctx, { corners: SQUARE })).ok).toBe(true);
            expect((await draw.line(ctx, { points: line })).ok).toBe(true);
            const [face] = [...mesh.faces.keys()];
            const r = await offset(ctx, { mode: 'push', faceIds: [face], distance });
            expect(r.ok, JSON.stringify(r.error)).toBe(true);
            expect(validateMesh(mesh)).toEqual([]);
            expect(computeSignedVolume(mesh)).toBeCloseTo(0.5, 9);
            const zs = [...mesh.faces.values()].flatMap((f) => mesh.getFaceVertices(f).map((v) => v.position.z));
            const slabSide = Math.min(...zs) < -0.25 ? -1 : 1;
            const loose = [...mesh.halfEdges.values()].filter(isDetachedWire).length;
            if (side === slabSide) expect(loose).toBe(0); // along the slab's wall: an edge of it
            else expect(loose).toBeGreaterThanOrEqual(2);
        });
    });
});
