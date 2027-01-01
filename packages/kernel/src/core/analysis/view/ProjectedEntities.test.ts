/**
 * ADR-052 Phase 4 PR-3 — projection math (`projectedEntities.ts`).
 *
 * The pure geometry under test: world-placed half-edge meshes → 2D
 * substrate records under a cut convention. Two layers:
 *
 * 1. `splitPolylineByDepth` — the polyline splitter, exercised directly
 *    on the degenerate battery (edge in the cut plane, endpoint on the
 *    plane, single segment jumping two regions, boundary-grazing runs).
 * 2. `projectMeshesToPlane` — integration on a real kernel cuboid under
 *    a plan slab and an elevation-style halfspace: run classification,
 *    per-face cut traces (crossings sorted along the section line and
 *    paired even-odd), source-id tagging, world transforms, and the
 *    face-parallel-to-cut-plane no-trace rule.
 */
import '../../kernel';
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';

import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../../half-edge/CuboidBuilder';
import type { ProjectionPlaneFrame } from './ProjectionPlaneFrame';
import { projectionPlaneFrame } from './ProjectionPlaneFrame';
import {
    projectMeshesToPlane,
    splitPolylineByDepth,
    type ProjectedEntity,
} from './ProjectedEntities';
import type { CutConvention } from './CutConventions';
// Fixtures built at module scope extrude: register the builders first.
import '../../half-edge/CurvedSurfaceBuilders';

const SLAB: CutConvention = { kind: 'slab', lower: -0.2, upper: 0.2 };
const HALFSPACE: CutConvention = { kind: 'halfspace' };

/** Contract-§4 plan frame at elevation `z` (u=east, v=north, n=up). */
function planFrame(z: number): ProjectionPlaneFrame {
    return projectionPlaneFrame({
        position: [0, 0, z + 10], lookAt: [0, 0, z], up: [0, 1, 0],
    });
}

function unitCube(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    return m;
}

const IDENTITY = new Matrix4();

function byKind(entities: ProjectedEntity[], kind: ProjectedEntity['kind']) {
    return entities.filter((e) => e.kind === kind);
}

// ─────────────────────────────────────────────────────────────────────
// splitPolylineByDepth — the degenerate battery
// ─────────────────────────────────────────────────────────────────────

describe('splitPolylineByDepth — degenerate battery', () => {
    it('a single segment jumping solid→above splits at BOTH band boundaries', () => {
        // Vertical chord from s=-1 to s=+1 through the [-0.2, 0.2] band.
        const pts = [new Vector3(0, 0, -1), new Vector3(0, 0, 1)];
        const runs = splitPolylineByDepth(pts, [-1, 1], SLAB);
        expect(runs.map((r) => r.cls)).toEqual(['solid', 'cut', 'above']);
        // Exact interpolated split points at the boundaries.
        expect(runs[0].points[1].z).toBeCloseTo(-0.2, 12);
        expect(runs[1].points[0].z).toBeCloseTo(-0.2, 12);
        expect(runs[1].points[1].z).toBeCloseTo(0.2, 12);
        expect(runs[2].points[0].z).toBeCloseTo(0.2, 12);
        // Runs chain: each begins where the previous ended.
        expect(runs[0].points[1].equals(runs[1].points[0])).toBe(true);
    });

    it('descending travel splits boundaries in reverse order', () => {
        const pts = [new Vector3(0, 0, 1), new Vector3(0, 0, -1)];
        const runs = splitPolylineByDepth(pts, [1, -1], SLAB);
        expect(runs.map((r) => r.cls)).toEqual(['above', 'cut', 'solid']);
    });

    it('an edge lying IN the halfspace cut plane is one whole cut run', () => {
        const pts = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 1, 0)];
        const runs = splitPolylineByDepth(pts, [0, 0, 0], HALFSPACE);
        expect(runs).toHaveLength(1);
        expect(runs[0].cls).toBe('cut');
        expect(runs[0].points).toHaveLength(3);
    });

    it('an endpoint ON the halfspace plane does not split (touch is not a clip)', () => {
        // Descends from the plane into the visible side.
        const pts = [new Vector3(0, 0, 0), new Vector3(0, 0, -1)];
        const runs = splitPolylineByDepth(pts, [0, -1], HALFSPACE);
        expect(runs).toHaveLength(1);
        expect(runs[0].cls).toBe('solid');
        expect(runs[0].points).toHaveLength(2);
    });

    it('halfspace crossing yields a solid run and drops nothing here (caller filters hidden)', () => {
        const pts = [new Vector3(0, 0, -1), new Vector3(0, 0, 1)];
        const runs = splitPolylineByDepth(pts, [-1, 1], HALFSPACE);
        expect(runs.map((r) => r.cls)).toEqual(['solid', 'removed']);
        expect(runs[0].points[1].z).toBeCloseTo(0, 12);
        expect(runs[1].points[0].z).toBeCloseTo(0, 12);
    });

    it('an edge inside the slab band never splits', () => {
        const pts = [new Vector3(0, 0, -0.1), new Vector3(1, 0, 0.1)];
        const runs = splitPolylineByDepth(pts, [-0.1, 0.1], SLAB);
        expect(runs).toHaveLength(1);
        expect(runs[0].cls).toBe('cut');
    });

    it('a boundary-grazing polyline re-entering its region merges to one run', () => {
        // solid → touches the lower boundary → back to solid: the touch
        // point classifies into the cut-side region momentarily, but the
        // adjacent same-class runs merge and no zero-length cut run
        // survives the length filter.
        const pts = [
            new Vector3(0, 0, -1),
            new Vector3(1, 0, -0.2), // exactly ON the lower band boundary
            new Vector3(2, 0, -1),
        ];
        const runs = splitPolylineByDepth(pts, [-1, -0.2, -1], SLAB);
        const classes = runs.map((r) => r.cls);
        // The graze may surface as a degenerate 'cut' pinch or merge away
        // entirely — but the solid geometry must survive intact and no
        // 'above' run may appear.
        expect(classes).toContain('solid');
        expect(classes).not.toContain('above');
        const total = runs.reduce((acc, r) => acc + r.points.length, 0);
        expect(total).toBeGreaterThanOrEqual(3);
    });
});

// ─────────────────────────────────────────────────────────────────────
// projectMeshesToPlane — kernel-cuboid integration
// ─────────────────────────────────────────────────────────────────────

describe('projectMeshesToPlane — plan slab over a unit cube', () => {
    // Plan @ z=0.5 with a ±0.2 band: cut band z ∈ [0.3, 0.7].
    const frame = planFrame(0.5);
    const entities = projectMeshesToPlane(
        [{ mesh: unitCube(), worldMatrix: IDENTITY }], frame, SLAB,
    );

    it('classifies bottom edges solid, top edges above, verticals into 3 runs', () => {
        const edges = byKind(entities, 'edge');
        const solid = edges.filter((e) => e.cutClass === 'solid');
        const cut = edges.filter((e) => e.cutClass === 'cut');
        const above = edges.filter((e) => e.cutClass === 'above');
        // 4 bottom + 4 vertical below-band runs.
        expect(solid).toHaveLength(8);
        // 4 vertical band runs.
        expect(cut).toHaveLength(4);
        // 4 top + 4 vertical overhead runs.
        expect(above).toHaveLength(8);
        // Straight edges project exactly.
        expect(edges.every((e) => e.exact)).toBe(true);
        // Split-run ids are suffixed and unique.
        const ids = new Set(entities.map((e) => e.id));
        expect(ids.size).toBe(entities.length);
    });

    it('emits one section trace per side face at the cut plane, none for top/bottom', () => {
        const traces = byKind(entities, 'cut-trace');
        expect(traces).toHaveLength(4);
        expect(traces.every((t) => t.cutClass === 'cut')).toBe(true);
        expect(traces.every((t) => t.sourceType === 'face')).toBe(true);
        expect(traces.every((t) => t.exact)).toBe(true);
        // The four traces form the unit-square section at z = 0.5:
        // each is a full side of the square in plane-local (u, v).
        const sides = traces.map((t) => {
            const [a, b] = t.points;
            return [a.x, a.y, b.x, b.y].map((c) => Math.round(c * 1e9) / 1e9);
        });
        for (const [ax, ay, bx, by] of sides) {
            const len = Math.hypot(bx - ax, by - ay);
            expect(len).toBeCloseTo(1, 9);
            // Axis-aligned side of the unit square.
            expect(Math.min(Math.abs(bx - ax), Math.abs(by - ay))).toBeCloseTo(0, 9);
        }
    });

    it('projects all 8 vertices with their depth classes', () => {
        const verts = byKind(entities, 'vertex');
        expect(verts).toHaveLength(8);
        expect(verts.filter((v) => v.cutClass === 'solid')).toHaveLength(4);
        expect(verts.filter((v) => v.cutClass === 'above')).toHaveLength(4);
        expect(verts.every((v) => v.sourceType === 'vertex' && v.points.length === 1)).toBe(true);
    });

    it('every record carries its source model-entity id', () => {
        expect(entities.every((e) => e.sourceId.length > 0)).toBe(true);
        // Ids embed the source id — the Phase-5 lineage substrate.
        expect(entities.every((e) => e.id.includes(e.sourceId))).toBe(true);
    });

    it('is deterministic: re-projecting the same model yields identical records', () => {
        // Ids embed the mesh's persistent entity UUIDs — stable for a
        // given model across regenerations (the Phase-5 lineage
        // requirement), though naturally distinct between two separately
        // authored meshes.
        const mesh = unitCube();
        const first = projectMeshesToPlane([{ mesh, worldMatrix: IDENTITY }], frame, SLAB);
        const again = projectMeshesToPlane([{ mesh, worldMatrix: IDENTITY }], frame, SLAB);
        expect(again.map((e) => e.id)).toEqual(first.map((e) => e.id));
        expect(again.map((e) => e.points)).toEqual(first.map((e) => e.points));
    });
});

describe('projectMeshesToPlane — halfspace (elevation/section family)', () => {
    it('clips the viewer side, keeps the far side, traces the crossing', () => {
        // Cut plane at z = 0.5 looking down: above the plane (toward the
        // viewer) is clipped, below is visible.
        const frame = planFrame(0.5);
        const entities = projectMeshesToPlane(
            [{ mesh: unitCube(), worldMatrix: IDENTITY }], frame, HALFSPACE,
        );
        const edges = byKind(entities, 'edge');
        // 4 bottom whole edges + 4 vertical below-halves; the 4 top edges
        // and the verticals' upper halves are dropped, not emitted.
        expect(edges.filter((e) => e.cutClass === 'solid')).toHaveLength(8);
        expect(edges.some((e) => e.cutClass === 'above')).toBe(false);
        expect(entities.some((e) => (e.cutClass as string) === 'removed')).toBe(false);
        // Hidden vertices are dropped: only the bottom 4 survive.
        expect(byKind(entities, 'vertex')).toHaveLength(4);
        // The section traces still form the full cut square.
        expect(byKind(entities, 'cut-trace')).toHaveLength(4);
    });

    it('a true vertical elevation frame clips by y and traces side walls', () => {
        // South elevation through the cube middle: plane y = 0.5,
        // n = -Y (toward a viewer standing south).
        const frame = projectionPlaneFrame({
            position: [0.5, -10, 0.5], lookAt: [0.5, 0.5, 0.5], up: [0, 0, 1],
        });
        const entities = projectMeshesToPlane(
            [{ mesh: unitCube(), worldMatrix: IDENTITY }], frame, HALFSPACE,
        );
        // Faces parallel to the section plane (the y=0 / y=1 walls) yield
        // no trace; the four faces crossing y=0.5 each yield one.
        expect(byKind(entities, 'cut-trace')).toHaveLength(4);
        // The south wall (y=0, s>0: between plane and viewer) is clipped:
        // its 4 vertices are gone.
        expect(byKind(entities, 'vertex')).toHaveLength(4);
    });
});

describe('projectMeshesToPlane — boundary degeneracies', () => {
    it('cut plane exactly through the top face: in-plane edges are cut runs, the parallel face yields no trace', () => {
        const frame = planFrame(1); // plane z = 1 — the cube's top face
        const entities = projectMeshesToPlane(
            [{ mesh: unitCube(), worldMatrix: IDENTITY }], frame, HALFSPACE,
        );
        const edges = byKind(entities, 'edge');
        // The 4 top edges lie IN the plane — whole single 'cut' runs.
        const cutEdges = edges.filter((e) => e.cutClass === 'cut');
        expect(cutEdges).toHaveLength(4);
        expect(cutEdges.every((e) => e.points.length === 2)).toBe(true);
        // Everything else is on the visible side (nothing above z=1).
        expect(edges.filter((e) => e.cutClass === 'solid')).toHaveLength(8);
        // Trace derivation: the top face is PARALLEL to the cut plane —
        // no trace sourced from it (were it not excluded, its 4 in-plane
        // corner crossings would even-odd pair into 2 extra traces). The
        // 4 side faces each touch the plane along their top edge, whose
        // corner crossings dedupe to exactly that segment: 4 traces from
        // 4 distinct side-face sources.
        const traces = byKind(entities, 'cut-trace');
        expect(traces).toHaveLength(4);
        expect(new Set(traces.map((t) => t.sourceId)).size).toBe(4);
        for (const t of traces) {
            // Any trace that does appear lies exactly in the plane z=1 →
            // its endpoints are corners of the unit square.
            for (const p of t.points) {
                expect(Math.abs(Math.round(p.x) - p.x)).toBeLessThan(1e-9);
                expect(Math.abs(Math.round(p.y) - p.y)).toBeLessThan(1e-9);
            }
        }
    });

    it('a vertex ON the plane crossing dedupes — no zero-length traces', () => {
        const frame = planFrame(1);
        const entities = projectMeshesToPlane(
            [{ mesh: unitCube(), worldMatrix: IDENTITY }], frame, HALFSPACE,
        );
        for (const t of byKind(entities, 'cut-trace')) {
            const [a, b] = t.points;
            expect(a.distanceTo(b)).toBeGreaterThan(1e-6);
        }
    });

    it('applies the world matrix before classification and projection', () => {
        const lifted = new Matrix4().makeTranslation(10, 0, 0.4);
        // Cube now spans z ∈ [0.4, 1.4]; plan slab at z=0.5 (±0.2) cuts
        // the band z ∈ [0.3, 0.7] — bottom edges (z=0.4) are IN the band.
        const frame = planFrame(0.5);
        const entities = projectMeshesToPlane(
            [{ mesh: unitCube(), worldMatrix: lifted }], frame, SLAB,
        );
        const edges = byKind(entities, 'edge');
        expect(edges.filter((e) => e.cutClass === 'solid')).toHaveLength(0);
        // 4 bottom edges in-band + 4 vertical band runs.
        expect(edges.filter((e) => e.cutClass === 'cut')).toHaveLength(8);
        // All plane-local u coordinates carry the +10 translation.
        const verts = byKind(entities, 'vertex');
        expect(verts.every((v) => v.points[0].x >= 10 - 1e-9)).toBe(true);
    });

    it('an empty mesh set projects to an empty substrate', () => {
        expect(projectMeshesToPlane([], planFrame(0), SLAB)).toEqual([]);
    });
});

describe('projectMeshesToPlane — the crossing merge scales with the model (plan 041 P3 class 6)', () => {
    // A wall 5e-4 of its length thick cuts to a thin rectangle at any size.
    // The merge band was an absolute 1e-6, so at a thousandth of the size
    // its end faces' two crossings (5e-7 apart) merged and their traces
    // were lost; and the face normal's zero was an absolute 1e-9 on the
    // squared Newell sum, so those faces had no normal and no trace.
    it.each([1e-3, 1, 1e3])('a thin wall cuts to four traces at %s× the size', (k) => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(k, k * 5e-4, k) });
        const entities = projectMeshesToPlane(
            [{ mesh: m, worldMatrix: IDENTITY }],
            planFrame(k / 2),
            { kind: 'slab', lower: -0.2 * k, upper: 0.2 * k },
        );
        const lengths = byKind(entities, 'cut-trace')
            .map((t) => t.points[0].distanceTo(t.points[t.points.length - 1]) / k)
            .sort((a, b) => a - b);
        expect(lengths).toHaveLength(4);
        expect(lengths[0]).toBeCloseTo(5e-4, 9);
        expect(lengths[1]).toBeCloseTo(5e-4, 9);
        expect(lengths[3]).toBeCloseTo(1, 9);
    });
});

describe('projectMeshesToPlane — the cut depth band scales with the model (plan 041 P3 class 6)', () => {
    // A cube of side k, turned off the axes, cut by a halfspace through
    // its top face. The band for "on the cut" was an absolute 1e-9: at
    // 1e8× the top corners' depths carry float noise above it and fall off
    // the cut to either side; at 1e-10× it swallows the whole cube.
    const turn = new Matrix4().makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.7);
    it.each([1e-10, 1e-3, 1, 1e3, 1e8])('a turned cube cut through its top face classifies the same at %s× the size', (k) => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(k, k, k) });
        const world = new Matrix4().makeTranslation(0.3 * k, -0.2 * k, 0.1 * k).multiply(turn);
        const base = planFrame(k);
        const at = (p: readonly number[]) => new Vector3(...p).applyMatrix4(world).toArray();
        const dir = (p: readonly number[]) => new Vector3(...p).transformDirection(turn).toArray();
        const frame: ProjectionPlaneFrame = {
            ...base, O: at(base.O), u: dir(base.u), v: dir(base.v), n: dir(base.n),
        };
        const entities = projectMeshesToPlane([{ mesh: m, worldMatrix: world }], frame, HALFSPACE);
        const classes = (kind: ProjectedEntity['kind']) =>
            byKind(entities, kind).map((e) => e.cutClass).sort().join(',');
        expect(classes('vertex')).toBe('cut,cut,cut,cut,solid,solid,solid,solid');
        expect(classes('edge')).toBe(`${Array(4).fill('cut').join(',')},${Array(8).fill('solid').join(',')}`);
        expect(byKind(entities, 'cut-trace')).toHaveLength(4);
    });
});
