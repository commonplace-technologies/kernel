/**
 * A Boolean whose result is closed solids that touch only along an edge
 * keeps them apart: each solid its own copy of the edge, on its own
 * vertices, and nothing shared (decided 2026-12-19, amending ADR-110; the
 * same as solids that touch at a point, ADR-034 property 4). Until then
 * the edge was joined as two uses of one edge.
 *
 * - a union of two boxes touching along an edge, along all of it and
 *   along part of it;
 * - a difference that cuts an L through its reflex corner, and an
 *   intersection of two L's, each leaving two boxes on one edge;
 * - two boxes touching at a corner only;
 * - shells the model already joined on an edge (drawn onto it, ADR-110
 *   D7) stay joined through a Boolean elsewhere on them.
 *
 * Each in three frames (axis-aligned; rotated, off the origin; building
 * scale, tilted, off the origin), on both engines, with validator rules
 * 1–30 and the volume in closed form.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { collectRadialRing, edgeStoresRadialRing } from '../half-edge/RadialRingCore';
import { RADIAL_FRAMES, at, twoBoxesSharingAnEdge, type RadialFrame } from '../half-edge/RadialFixtures.testutil';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { loadExactBooleanEngine, meshDifference, meshIntersection, meshUnion, type BooleanOptions, type BooleanResult } from './MeshBoolean';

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
    await loadExactBooleanEngine();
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

/** Points that hold more than one vertex, and how many each. */
function coincident(mesh: HalfEdgeMesh): number[] {
    const by = new Map<string, number>();
    for (const v of mesh.vertices.values()) { const k = v.position.toArray().join(','); by.set(k, (by.get(k) ?? 0) + 1); }
    return [...by.values()].filter((n) => n > 1);
}

/** The checks every edge-touch result passes: `shells` closed solids, no edge shared, `points` points held twice. */
function expectApart(r: BooleanResult, f: RadialFrame, volume: number, shells: number, points: number): HalfEdgeMesh {
    expect(r.ok, r.ok ? '' : r.detail).toBe(true);
    if (!r.ok) throw new Error('refused');
    const mesh = r.mesh;
    expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
    expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
    expect(sharedEdges(mesh)).toHaveLength(0);
    expect([...mesh.halfEdges.values()].filter((h) => h.radialNext)).toHaveLength(0);
    const mp = computeMassProperties(mesh);
    expect(mp.shells.length).toBe(shells);
    expect(mp.shells.every((s) => s.closed)).toBe(true);
    // Each solid keeps its own copy of the edge's ends: the points the edge
    // runs between hold one vertex per solid.
    const twice = coincident(mesh);
    expect(twice.length).toBe(points);
    expect(twice.every((n) => n === 2)).toBe(true);
    expect(computeSignedVolume(mesh)).toBeCloseTo(volume * f.s ** 3, 5);
    // Save / load round-trips it.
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

const ENGINES: Record<string, BooleanOptions> = { exact: { exactFirst: true, exactOnly: true }, bsp: {} };

for (const [name, f] of Object.entries(RADIAL_FRAMES)) {
    for (const [engine, o] of Object.entries(ENGINES)) {
        describe(`a Boolean leaves two solids touching along an edge apart — ${name}, ${engine}`, () => {
            it('the union of two boxes touching along a whole edge: two solids, two points held twice', () => {
                const a = box(f, 0, 2, 0, 2, 0, 2), b = box(f, 2, 4, 2, 4, 0, 2);
                const mesh = expectApart(meshUnion(a, b, o), f, 16, 2, 2);
                expect(mesh.vertices.size).toBe(16);
            });

            it('the union of two boxes touching along PART of an edge: the taller box keeps its edge whole', () => {
                const a = box(f, 0, 2, 0, 2, 0, 2), b = box(f, 2, 4, 2, 4, 0, 1);
                const mesh = expectApart(meshUnion(a, b, o), f, 12, 2, 1);
                // The short box's top corner on the tall box's edge is no vertex of the tall box.
                expect(mesh.vertices.size).toBe(16);
            });

            it('a difference that cuts an L through its reflex corner leaves two boxes apart', () => {
                const cutter = box(f, 2, 5, -1, 2, -1, 3);
                expectApart(meshDifference(ell(f, 'q2'), cutter, o), f, 16, 2, 2);
            });

            it('the intersection of two L\'s that share two opposite quadrants: two boxes apart', () => {
                expectApart(meshIntersection(ell(f, 'q2'), ell(f, 'q4'), o), f, 16, 2, 2);
            });

            it('a union that shares no edge is not touched (no ring, no coincident vertices)', () => {
                const r = meshUnion(box(f, 0, 2, 0, 2, 0, 2), box(f, 1, 3, 1, 3, 1, 3), o);
                expect(r.ok).toBe(true);
                if (!r.ok) return;
                expect(sharedEdges(r.mesh)).toHaveLength(0);
                expect(coincident(r.mesh)).toEqual([]);
                expect(computeSignedVolume(r.mesh)).toBeCloseTo(15 * f.s ** 3, 5);
            });
        });
    }

    describe(`shells drawn onto one edge stay joined through a Boolean — ${name}`, () => {
        it('a box cut from the far corner of one of two boxes drawn onto one edge: the edge keeps its two uses', () => {
            const { mesh: a } = twoBoxesSharingAnEdge(f);
            const cutter = box(f, 1.5, 2.5, 1.5, 2.5, 0.5, 1.5);
            const r = meshDifference(a, cutter, { exactFirst: true });
            expect(r.ok, r.ok ? '' : r.detail).toBe(true);
            if (!r.ok) return;
            expect(validateMesh(r.mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
            const shared = sharedEdges(r.mesh);
            expect(shared).toHaveLength(1);
            expect(collectRadialRing(shared[0], r.mesh.loopWalkBound(), 'test')).toHaveLength(4);
            expect(length(shared[0])).toBeCloseTo(f.s, 6);
            expect(coincident(r.mesh)).toEqual([]);
            expect(computeSignedVolume(r.mesh)).toBeCloseTo((2 - 0.125) * f.s ** 3, 5);
        });
    });
}
