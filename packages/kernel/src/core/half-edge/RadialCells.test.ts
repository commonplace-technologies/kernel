/**
 * ADR-110 — the regions of space a mesh's faces enclose, named
 * (`RadialEdgeOps.radialCells`, 2026-10-15). They are the classes of the
 * face-side walk validator rule 30 counts `b₂` from, less the unbounded
 * one of each component, each with a derived id, the face sides that
 * bound it and its volume. On the phase 3 fixtures in three frames:
 * axis-aligned; rotated, off the origin; building scale, tilted, off the
 * origin. Ground truth is each fixture's closed-form volume.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addOrientedCuboidShell } from './CuboidBuilder';
import { RADIAL_FIXTURES, RADIAL_FRAMES, at } from './RadialFixtures.testutil';
import { loadRadialRing, radialEdgeOpsOrNull } from './RadialRingCore';

beforeAll(async () => { await loadRadialRing(); });

const ops = () => radialEdgeOpsOrNull()!;

/** Each fixture's cells: their volumes in frame units, sorted. A cylinder's is its composer soup's (chords), within 1 %. */
const VOLUMES: Record<string, number[]> = {
    'a box with a fin on one edge': [8],
    'a box with fins on two adjacent edges': [8],
    'a 2 × 1 × 1 box with an inner wall': [1, 1],
    'two boxes sharing an edge': [1, 1],
    'a cylinder with a flange on its rim': [2 * Math.PI],
};

describe('radialCells: the regions a mesh encloses, named (ADR-110)', () => {
    for (const [fixture, build] of Object.entries(RADIAL_FIXTURES)) {
        for (const [name, f] of Object.entries(RADIAL_FRAMES)) {
            it(`${fixture} — ${name}: one cell per region (b₂), each with its closed-form volume`, () => {
                const { mesh } = build(f);
                const cells = ops().radialCells(mesh)!;
                expect(cells).not.toBeNull();
                expect(cells).toHaveLength(ops().radialCounts(mesh).b2);
                const want = VOLUMES[fixture];
                const got = cells.map((c) => c.volume / f.s ** 3).sort((a, b) => a - b);
                expect(got).toHaveLength(want.length);
                const curved = fixture.includes('cylinder');
                for (let i = 0; i < want.length; i++) {
                    if (curved) expect(Math.abs(got[i] - want[i]) / want[i]).toBeLessThan(0.01);
                    else expect(got[i]).toBeCloseTo(want[i], 6);
                }
                // A sheet hanging into a region (a fin, a flange) bounds nothing:
                // no face appears on both sides of one cell.
                for (const c of cells) {
                    for (const s of c.sides) expect(c.sides.some((o) => o.face === s.face && o.front !== s.front)).toBe(false);
                }
                // The ids are derived from face ids, so a save / load keeps them.
                const loaded = new HalfEdgeMesh();
                loaded.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
                expect(ops().radialCells(loaded)!.map((c) => c.id)).toEqual(cells.map((c) => c.id));
            });
        }
    }

    it('a box has one cell, its inside; a sheet has none; two boxes apart have one each', () => {
        const f = RADIAL_FRAMES['rotated, off the origin'];
        const box = new HalfEdgeMesh();
        addOrientedCuboidShell(box, [at(f, 0, 0, 0), at(f, 2, 0, 0), at(f, 2, 2, 0), at(f, 0, 2, 0)], 2 * f.s);
        const one = ops().radialCells(box)!;
        expect(one).toHaveLength(1);
        expect(one[0].volume).toBeCloseTo(8, 9);
        expect(one[0].sides.every((s) => !s.front)).toBe(true);
        const sheet = new HalfEdgeMesh();
        const vs = [at(f, 0, 0, 0), at(f, 1, 0, 0), at(f, 1, 1, 0)].map((p) => sheet.addVertex(p));
        for (let i = 0; i < 3; i++) sheet.makeFaceEdge(vs[i], vs[(i + 1) % 3]);
        expect(ops().radialCells(sheet)).toEqual([]);
        addOrientedCuboidShell(box, [at(f, 5, 0, 0), at(f, 6, 0, 0), at(f, 6, 1, 0), at(f, 5, 1, 0)], f.s);
        expect(ops().radialCells(box)!.map((c) => +c.volume.toFixed(9)).sort()).toEqual([1, 8]);
    });
});
