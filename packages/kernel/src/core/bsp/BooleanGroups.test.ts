/**
 * The exact Boolean cut cluster by cluster (`BooleanGroups.ts`) must
 * answer as the whole Boolean would:
 *
 * - Shells are only apart when their true extents are: a cylinder raised
 *   from a circle has its two corners on its seam, so a box of corners is
 *   a segment, and two overlapping cylinders were cut as strangers and
 *   both kept whole (the union's volume the sum of theirs).
 * - A cluster of one operand's shells, kept or dropped without the
 *   engine, is checked as the engine checks an operand: a shell turned
 *   inside out on its own is refused, not carried into the result.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { meshUnionOfParts } from '../half-edge/DisjointShells';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadFaceArea } from '../half-edge/FaceAreaCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { separateGroups } from './BooleanGroups';
import { withOperandWeld } from './BooleanScale';
import { loadExactBooleanEngine, meshUnion } from './MeshBoolean';
import type { BooleanOp } from './Recombine';
import { pinchedVertices } from '../half-edge/PinchedVertices';
import { meshStoresRadialRing } from '../half-edge/RadialRingCore';
import { RADIAL_FRAMES, twoBoxesSharingAnEdge } from '../half-edge/RadialFixtures.testutil';

beforeAll(async () => {
    await Promise.all([
        loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(),
        loadHostPatchImpl(), loadFaceArea(), loadExactBooleanEngine(),
    ]);
}, 120_000);

function cylinder(cx: number, cy: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face } = mesh.makeCircleEdge(new Vector3(cx, cy, 0), 1, new Vector3(0, 0, 1));
    const twin = face.outerLoop!.twin!;
    mesh.extrudeFace(face, 1);
    closeBottomFromNullFaceLoop(mesh, twin);
    return mesh;
}

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

/** A unit box at x ∈ [40, 41] wound inward (mirrored across x = 40.5). */
function insideOutBox(): HalfEdgeMesh {
    const m = box([40, 0, 0], [41, 1, 1]);
    for (const v of m.vertices.values()) v.position.x = 81 - v.position.x;
    return m;
}

function exact(a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp) {
    return withOperandWeld([a, b], () => exactBoolean(a, b, op));
}

function volumeOf(a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp): number {
    const r = exact(a, b, op);
    if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(r.mesh).volume!;
}

describe('Boolean clusters: curved shells', () => {
    // Two unit cylinders 1.5 apart overlap in a lens; their seams sit at
    // (1, 0) and (1, 1.5), 1.5 apart, far more than any band reaches. A
    // third cylinder 50 away makes the Boolean group.
    const pair = () => meshUnionOfParts(cylinder(0, 0), [cylinder(50, 0)]);
    const lens = 2 * Math.acos(0.75) - 1.5 * Math.sqrt(1 - 0.75 ** 2);

    it('keeps two overlapping cylinders in one cluster', () => {
        const groups = separateGroups(pair(), cylinder(0, 1.5));
        expect(groups).not.toBeNull();
        expect(groups!.length).toBe(2);
        expect(groups!.some((g) => g.a && g.b)).toBe(true);
    });

    it.each([
        ['union', 3 * Math.PI - lens],
        ['difference', 2 * Math.PI - lens],
        ['intersection', lens],
    ] as const)('the %s agrees with the whole Boolean of the two that meet', (op, want) => {
        const whole = volumeOf(cylinder(0, 0), cylinder(0, 1.5), op);
        const far = op === 'intersection' ? 0 : Math.PI;
        expect(whole + far).toBeCloseTo(want, 6);
        expect(volumeOf(pair(), cylinder(0, 1.5), op)).toBeCloseTo(want, 6);
    }, 120_000);
});

describe('Boolean clusters: a shell turned inside out on its own', () => {
    it.each(['union', 'difference', 'intersection'] as const)('the exact %s refuses it as the whole Boolean does', (op) => {
        const a = meshUnionOfParts(box([0, 0, 0], [2, 2, 2]), [insideOutBox()]);
        expect(separateGroups(a, box([1, 1, 1], [3, 3, 3]))?.length).toBe(2);
        const r = exact(a, box([1, 1, 1], [3, 3, 3]), op);
        expect(r.kind === 'refused' && `${r.stage}:${r.reason}`).toBe('input:not-closed');
        const alone = exact(insideOutBox(), box([40.5, 0.5, 0.5], [42, 2, 2]), op);
        expect(alone.kind === 'refused' && `${alone.stage}:${alone.reason}`).toBe('input:not-closed');
    }, 120_000);

    it('the public Boolean refuses it, though the operand as a whole has a positive volume', () => {
        const a = meshUnionOfParts(box([0, 0, 0], [2, 2, 2]), [insideOutBox()]);
        const r = meshUnion(a, box([1, 1, 1], [3, 3, 3]), { exactFirst: true });
        expect(r.ok ? 'ok' : r.reason).toBe('inverted-operand');
    }, 120_000);

    it('still takes a void: a shell wound inward inside the shell it hollows', () => {
        const hollow = box([10, 10, 10], [11, 11, 11]);
        for (const v of hollow.vertices.values()) v.position.x = 21 - v.position.x;
        const a = meshUnionOfParts(box([0, 0, 0], [30, 30, 30]), [hollow]);
        const r = meshUnion(a, box([25, 25, 25], [35, 35, 35]), { exactFirst: true });
        expect(r.ok ? 'ok' : r.reason).not.toBe('inverted-operand');
    }, 120_000);
});

describe('Boolean clusters: solids that touch along an edge', () => {
    // Fuzz hunt bucket 8365c9b4ee: two boxes of one operand touching along
    // an edge, united with a box far off. The uncut cluster came back with
    // the edge as two twin pairs between the same vertices, the two solids
    // pinched at its ends: a push of one then dragged the other's corner.
    // Solids that only touch along an edge share nothing (ADR-110 as
    // amended 2026-12-19): each keeps its own ends.
    it('a cluster kept uncut keeps the two solids apart, each with its own ends', () => {
        const touching = meshUnion(box([1, 0.5, 0], [1.5, 1, 0.5]), box([1, -0.5, 0.5], [1.5, 0.5, 1]), { exactFirst: true });
        if (!touching.ok) throw new Error(touching.reason);
        expect(meshStoresRadialRing(touching.mesh)).toBe(false);
        const r = meshUnion(touching.mesh, box([-20, 0, 0], [-19.5, 0.5, 0.5]), { exactFirst: true });
        if (!r.ok) throw new Error(r.reason);
        expect(r.engine?.used).toBe('exact');
        expect(pinchedVertices(r.mesh)).toEqual([]);
        expect(meshStoresRadialRing(r.mesh)).toBe(false);
        expect(r.mesh.vertices.size).toBe(24);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    }, 120_000);

    it('two boxes drawn onto one edge, kept uncut, keep the edge as two uses of one edge', () => {
        const { mesh } = twoBoxesSharingAnEdge(RADIAL_FRAMES['axis-aligned']);
        const r = meshUnion(mesh, box([-20, 0, 0], [-19.5, 0.5, 0.5]), { exactFirst: true });
        if (!r.ok) throw new Error(r.reason);
        expect(r.engine?.used).toBe('exact');
        expect(pinchedVertices(r.mesh)).toEqual([]);
        expect(meshStoresRadialRing(r.mesh)).toBe(true);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    }, 120_000);
});
