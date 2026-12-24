/**
 * The bridge from a grazing cut's end to the other face's outline
 * (`ImprintEndBridge.ts`) is laid only where that outline crosses the
 * edge in its interior. Where the edge ends there, at a corner of its own
 * face, the cut's end is that corner solved a hair short, and the seams'
 * refinement makes them one vertex: a bridge there is a sliver seam the
 * other operand has no edge for (ABC 00061028's push, refused
 * `imprint:unpartnered` after an earlier change: a 1.8e-7 bridge to a cutter's corner).
 * Farther short than a few welds, the solve ended early along a grazing
 * stretch and the bridge is laid (fuzz hunt fb9ff3ce53).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { bridgesOnto } from './ImprintEndBridge';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

const TOL = 1e-7;

/** The face of `mesh` whose every corner satisfies `on`. */
function faceWhere(mesh: HalfEdgeMesh, on: (p: Vector3) => boolean): Face {
    const f = [...mesh.faces.values()].find((x) => mesh.getFaceVertices(x, 'outer').every((v) => on(v.position)));
    if (!f) throw new Error('no such face');
    return f;
}

/**
 * Onto: the top of a slab, z = 0 over [-1, 1]². From: the wall x = `x0` of
 * a block standing on it, its bottom edge on the slab's top from y = 0 to
 * the slab's outline y = 1, ending there at the block's corner. The cut
 * lies along that edge and ends `gap` short of the corner.
 */
function setting(gap: number) {
    const B = new HalfEdgeMesh();
    addCuboidShell(B, { min: new Vector3(-1, -1, -1), max: new Vector3(1, 1, 0) });
    const A = new HalfEdgeMesh();
    addCuboidShell(A, { min: new Vector3(0.5, 0, 0), max: new Vector3(0.8, 1, 0.5) });
    const onto = { mesh: B, face: faceWhere(B, (p) => Math.abs(p.z) < 1e-12) };
    const from = { mesh: A, face: faceWhere(A, (p) => Math.abs(p.x - 0.5) < 1e-12) };
    const piece = { curve: { type: 'line' as const }, start: new Vector3(0.5, 0.2, 0), end: new Vector3(0.5, 1 - gap, 0) };
    return { piece, pair: [from, onto], onto, faces: B.faces };
}

describe('bridgesOnto', () => {
    it('lays no bridge where the edge ends at the outline, at its own face\'s corner', () => {
        const s = setting(3 * TOL);
        expect(bridgesOnto([s.piece], s.pair, s.onto, s.faces, TOL)).toEqual([]);
    });

    it('lays one where the cut ends farther short of that corner (a grazing solve)', () => {
        const s = setting(20 * TOL);
        const bridges = bridgesOnto([s.piece], s.pair, s.onto, s.faces, TOL);
        expect(bridges.length).toBe(1);
        const ends = [bridges[0].start, bridges[0].end];
        expect(ends.some((p) => p.distanceTo(s.piece.end) <= TOL)).toBe(true);
        expect(ends.some((p) => p.distanceTo(new Vector3(0.5, 1, 0)) <= TOL)).toBe(true);
    });
});
