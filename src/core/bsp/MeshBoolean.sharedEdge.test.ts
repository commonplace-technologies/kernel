/**
 * ADR-110 ruling 4 — a Boolean whose result is two closed solids that
 * share an edge returns them joined there: one edge, two uses, each
 * solid's own (ADR-110 D1, D3). The recombined soup holds the edge once
 * per solid on one pair of welded vertices; the assembly gives each solid
 * its own copies of the edge's ends (`SharedEdgeSoup`), and the Boolean
 * joins the edge again (`RadialEdgeOps.joinCoincidentShells`). It used to
 * come back `numerical-failure` (`open-result`).
 *
 * - a union of two boxes touching along an edge, along all of it and
 *   along part of it;
 * - a difference that cuts an L through its reflex corner, and an
 *   intersection of two L's, each leaving two boxes on one edge;
 * - two boxes touching at a corner only are still refused (ADR-034
 *   property 4, decision), the operands untouched.
 *
 * Each in three frames (axis-aligned; rotated, off the origin; building
 * scale, tilted, off the origin), with validator rules 1–30, the volume in
 * closed form and ADR-110 D5's counts.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { collectRadialRing, edgeStoresRadialRing, radialEdgeOpsOrNull } from '../half-edge/RadialRingCore';
import { RADIAL_FRAMES, at, type RadialFrame } from '../half-edge/RadialFixtures.testutil';
import { loadKernel } from '../kernelLoad';
import { meshDifference, meshIntersection, meshUnion, type BooleanResult } from './MeshBoolean';

const EVERY_RULE = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
    checkRadialRing: true,
    checkComplexCounts: true,
} as const;

beforeAll(async () => {
    await loadKernel();
}, 120_000);

/** A prism over the footprint `(x, y)` points (counter-clockwise), from `z0` to `z1`, in frame `f`. */
function prism(f: RadialFrame, xy: ReadonlyArray<[number, number]>, z0: number, z1: number): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addPolygonPrismShell(m, xy.map(([x, y]) => at(f, x, y, z0)), (z1 - z0) * f.s);
    return m;
}

const box = (f: RadialFrame, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) =>
    prism(f, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], z0, z1);

/** The edges that store a ring (one half each). */
function sharedEdges(mesh: HalfEdgeMesh): HalfEdge[] {
    const out: HalfEdge[] = [];
    const seen = new Set<HalfEdge>();
    for (const h of mesh.halfEdges.values()) {
        if (!edgeStoresRadialRing(h) || seen.has(h)) continue;
        for (const m of collectRadialRing(h, mesh.loopWalkBound(), 'test')) { seen.add(m); if (m.twin) seen.add(m.twin); }
        out.push(h);
    }
    return out;
}

const length = (h: HalfEdge) => h.vertex.position.distanceTo(h.twin!.vertex.position);

/** The checks every shared-edge result passes. */
function expectJoined(r: BooleanResult, f: RadialFrame, volume: number, sharedLength: number): HalfEdgeMesh {
    expect(r.ok, r.ok ? '' : r.detail).toBe(true);
    if (!r.ok) throw new Error('refused');
    const mesh = r.mesh;
    expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
    expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
    // Two closed shells, one edge between them with two uses (a ring of four).
    const shared = sharedEdges(mesh);
    expect(shared).toHaveLength(1);
    const ring = collectRadialRing(shared[0], mesh.loopWalkBound(), 'test');
    expect(ring).toHaveLength(4);
    expect(length(shared[0])).toBeCloseTo(sharedLength * f.s, 6);
    // No two vertices at one point: the copies were merged by the join.
    const points = new Set([...mesh.vertices.values()].map((v) => v.position.toArray().join(',')));
    expect(points.size).toBe(mesh.vertices.size);
    expect(computeSignedVolume(mesh)).toBeCloseTo(volume * f.s ** 3, 5);
    const c = radialEdgeOpsOrNull()!.radialCounts(mesh);
    expect({ b0: c.b0, b1: c.b1, b2: c.b2, extraUses: c.extraUses, extraFans: c.extraFans })
        .toEqual({ b0: 1, b1: 0, b2: 2, extraUses: 1, extraFans: 2 });
    // Save / load round-trips the ring.
    const copy = new HalfEdgeMesh();
    copy.fromJSON(mesh.toJSON());
    expect(JSON.stringify(copy.toJSON())).toBe(JSON.stringify(mesh.toJSON()));
    return mesh;
}

/** An L over three quadrants about (2, 2): all but the one named. */
function ell(f: RadialFrame, missing: 'q2' | 'q4'): HalfEdgeMesh {
    return missing === 'q2'
        ? prism(f, [[0, 0], [4, 0], [4, 4], [2, 4], [2, 2], [0, 2]], 0, 2)
        : prism(f, [[0, 0], [2, 0], [2, 2], [4, 2], [4, 4], [0, 4]], 0, 2);
}

for (const [name, f] of Object.entries(RADIAL_FRAMES)) {
    describe(`ADR-110 ruling 4 — a Boolean leaves two solids on one edge — ${name}`, () => {
        it('the union of two boxes touching along a whole edge: two shells, the edge joined (D5: V 14, E 23, F 12)', () => {
            const a = box(f, 0, 2, 0, 2, 0, 2), b = box(f, 2, 4, 2, 4, 0, 2);
            const mesh = expectJoined(meshUnion(a, b), f, 16, 2);
            const c = radialEdgeOpsOrNull()!.radialCounts(mesh);
            expect({ V: c.V, E: c.E, F: c.F, H: c.H, chi: c.chi, coverV: c.coverV, coverE: c.coverE })
                .toEqual({ V: 14, E: 23, F: 12, H: 0, chi: 3, coverV: 16, coverE: 24 });
        });

        it('the union of two boxes touching along PART of an edge: the longer edge is split there (V 15, E 24, F 12)', () => {
            const a = box(f, 0, 2, 0, 2, 0, 2), b = box(f, 2, 4, 2, 4, 0, 1);
            const mesh = expectJoined(meshUnion(a, b), f, 12, 1);
            const c = radialEdgeOpsOrNull()!.radialCounts(mesh);
            expect({ V: c.V, E: c.E, F: c.F, chi: c.chi }).toEqual({ V: 15, E: 24, F: 12, chi: 3 });
        });

        it('a difference that cuts an L through its reflex corner leaves two boxes on one edge', () => {
            const cutter = box(f, 2, 5, -1, 2, -1, 3);
            expectJoined(meshDifference(ell(f, 'q2'), cutter), f, 16, 2);
        });

        it('the intersection of two L\'s that share two opposite quadrants: two boxes on one edge', () => {
            expectJoined(meshIntersection(ell(f, 'q2'), ell(f, 'q4')), f, 16, 2);
        });

        it('two boxes touching at a corner only are still refused (decision), the operands untouched', () => {
            const a = box(f, 0, 2, 0, 2, 0, 2), b = box(f, 2, 4, 2, 4, 2, 4);
            const before = [JSON.stringify(a.toJSON()), JSON.stringify(b.toJSON())];
            const r = meshUnion(a, b);
            expect(r.ok).toBe(false);
            if (!r.ok) expect(r.reason).toBe('numerical-failure');
            expect([JSON.stringify(a.toJSON()), JSON.stringify(b.toJSON())]).toEqual(before);
        });

        it('a union that shares no edge is not touched by the join (no ring, no coincident vertices)', () => {
            const r = meshUnion(box(f, 0, 2, 0, 2, 0, 2), box(f, 1, 3, 1, 3, 1, 3));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(sharedEdges(r.mesh)).toHaveLength(0);
            expect(computeSignedVolume(r.mesh)).toBeCloseTo(15 * f.s ** 3, 5);
        });
    });
}

