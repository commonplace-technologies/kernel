/**
 * A cut set apart from the shells it cannot reach (`BooleanGroups.ts`,
 * `reachGroups`): a façade of panels a few centimeters apart, one cluster
 * by the band, and cutters that meet two of them. The other panels are
 * kept (or, by an intersection, dropped) without a cut, and the result is
 * the whole Boolean's: the same volume, faces and corners, and every
 * panel the cut does not reach comes through with its own ids.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { meshUnionOfParts } from '../half-edge/DisjointShells';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { exactBoolean, exactBooleanWhole } from './ExactBoolean';
import { separateGroups } from './BooleanGroups';
import { withOperandWeld } from './BooleanScale';
import { loadExactBooleanEngine } from './MeshBoolean';
import type { BooleanOp } from './Recombine';

beforeAll(async () => { await loadExactBooleanEngine(); }, 120_000);

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}
function cylinder(cx: number, cy: number, z0: number, r: number, h: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face } = mesh.makeCircleEdge(new Vector3(cx, cy, z0), r, new Vector3(0, 0, 1));
    const twin = face.outerLoop!.twin!;
    mesh.extrudeFace(face, h);
    closeBottomFromNullFaceLoop(mesh, twin);
    return mesh;
}
/** 4 × 3 panels 1 × 1 × 0.25, 0.05 apart; a void in the panel at (1, 1). */
function facade(): HalfEdgeMesh {
    const parts: HalfEdgeMesh[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) parts.push(box([i * 1.05, j * 1.05, 0], [i * 1.05 + 1, j * 1.05 + 1, 0.25]));
    const hollow = box([1.05 + 0.4, 1.05 + 0.4, 0.1], [1.05 + 0.6, 1.05 + 0.6, 0.15]);
    for (const v of hollow.vertices.values()) v.position.x = 2 * 1.05 + 1 - v.position.x;
    return meshUnionOfParts(parts[0], [...parts.slice(1), hollow]);
}
/** A box pocket into the panel at (0, 0), a round hole through the panel at (1, 1) beside its void. */
function cutters(): HalfEdgeMesh {
    return meshUnionOfParts(box([0.2, 0.2, 0.15], [0.5, 0.5, 0.4]), [cylinder(1.05 + 0.25, 1.05 + 0.25, -0.1, 0.1, 0.5)]);
}

const corners = (m: HalfEdgeMesh) => [...m.vertices.values()].map((v) => v.position.toArray().map((x) => x.toFixed(9)).join()).sort();

describe('a cut set apart from the shells it cannot reach', () => {
    it('splits the façade: the panels the cutters can reach, and the rest', () => {
        const groups = separateGroups(facade(), cutters());
        expect(groups).not.toBeNull();
        expect(groups!.length).toBe(2);
        // The panels the cutters meet, the void with its panel, and any whose
        // box the round cutter's (a conservative sphere round its wall) meets.
        const [cut, kept] = groups!;
        expect(cut.a!.faces.size + kept.a!.faces.size).toBe(12 * 6 + 6);
        expect(kept.b).toBeNull();
        expect(kept.a!.faces.size).toBeGreaterThanOrEqual(8 * 6);
    });

    it.each(['difference', 'union', 'intersection'] as const)('the %s is the whole Boolean\'s', (op: BooleanOp) => {
        const a = facade(), b = cutters();
        const split = withOperandWeld([a, b], () => exactBoolean(a, b, op));
        const whole = withOperandWeld([a, b], () => exactBooleanWhole(a, b, op));
        if (split.kind !== 'exact' || whole.kind !== 'exact') throw new Error(`${split.kind} / ${whole.kind}`);
        expect(validateMesh(split.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeMassProperties(split.mesh).volume).toBeCloseTo(computeMassProperties(whole.mesh).volume!, 12);
        expect(split.volume).toBeCloseTo(whole.volume, 12);
        expect(split.mesh.faces.size).toBe(whole.mesh.faces.size);
        expect(split.mesh.halfEdges.size).toBe(whole.mesh.halfEdges.size);
        expect(corners(split.mesh)).toEqual(corners(whole.mesh));
        // The panels the cut does not reach keep their faces, ids and all.
        const far = separateGroups(a, b)![1].a!;
        for (const id of far.faces.keys()) expect(split.mesh.faces.has(id)).toBe(op !== 'intersection');
        for (const id of far.faces.keys()) expect(whole.mesh.faces.has(id)).toBe(op !== 'intersection');
    }, 120_000);
});
