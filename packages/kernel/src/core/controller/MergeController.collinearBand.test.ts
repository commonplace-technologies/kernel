/**
 * The collinear-corner heal (`mergeCollinearEdges`) reads the model's
 * linear tolerance, not the weld. A Boolean computed through
 * single-precision coordinates returns a corner on a straight edge a few
 * millionths of the model off its line (measured: up to 1.6e-6 on two
 * boxes 10 units across, 100 units from the origin). At the weld (1e-9 of
 * the model) those corners stayed, so the intersection lines of two
 * interpenetrating boxes came back in pieces and lost their midpoints.
 * A corner a visible distance off the line still stays (the erase crease
 * rule, `EraseController.crease.test.ts`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { MergeController } from './MergeController';

/** Rotation by `deg` about the unit axis `k` (Rodrigues' rotation formula), then an offset. */
function frame(tilted: boolean): (x: number, y: number, z: number) => Vector3 {
    if (!tilted) return (x, y, z) => new Vector3(x, y, z);
    const k = new Vector3(1, 2, 3).normalize();
    const t = (40 * Math.PI) / 180;
    const c = Math.cos(t), s = Math.sin(t);
    const offset = new Vector3(120, -75, 30);
    return (x, y, z) => {
        const p = new Vector3(x, y, z);
        const cross = new Vector3().crossVectors(k, p);
        return p.clone().multiplyScalar(c)
            .addScaledVector(cross, s)
            .addScaledVector(k, k.dot(p) * (1 - c))
            .add(offset);
    };
}

/** A square of side 4 with its first edge split at its middle, the split corner `off` from the line. */
function splitSquare(tilted: boolean, off: number): { mesh: HalfEdgeMesh; corner: string } {
    const at = frame(tilted);
    const mesh = new HalfEdgeMesh();
    const v = [at(0, 0, 2), at(4, 0, 2), at(4, 4, 2), at(0, 4, 2)].map((p) => mesh.addVertex(p));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(v[i], v[(i + 1) % 4]);
    const h = [...mesh.halfEdges.values()].find((x) => x.twin?.vertex === v[0] && x.vertex === v[1])!;
    // Off the line, in the square's plane, rounded to single precision.
    const mid = at(2, -off, 2);
    const corner = mesh.splitEdge(h, new Vector3(Math.fround(mid.x), Math.fround(mid.y), Math.fround(mid.z)));
    return { mesh, corner: corner.id };
}

describe('the collinear-corner heal reads the linear tolerance', () => {
    for (const tilted of [false, true]) {
        it(`a corner a Boolean left a float's rounding off its line heals (${tilted ? 'tilted' : 'axis'} frame)`, () => {
            for (const off of [0, 1.6e-7, 1.6e-6]) {
                const { mesh, corner } = splitSquare(tilted, off);
                new MergeController(mesh).mergeCollinearEdges();
                expect(mesh.vertices.has(corner), `off ${off}`).toBe(false);
                expect(mesh.vertices.size).toBe(4);
            }
        });

        it(`a corner a visible distance off its line stays (${tilted ? 'tilted' : 'axis'} frame)`, () => {
            for (const off of [1e-3, 0.05]) {
                const { mesh, corner } = splitSquare(tilted, off);
                new MergeController(mesh).mergeCollinearEdges();
                expect(mesh.vertices.has(corner), `off ${off}`).toBe(true);
            }
        });
    }
});
