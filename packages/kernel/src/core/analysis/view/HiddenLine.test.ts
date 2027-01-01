/**
 * ADR-097 P1 — hidden-line removal on planar geometry: exact breaks,
 * the drafting conventions (coincident and coplanar lines stay visible),
 * cut-band exemptions, caps, instances, and a building-scale tilted frame.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector2, Vector3 } from '../../math/linear';

import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../../half-edge/CuboidBuilder';
import { projectionPlaneFrame, type ProjectionPlaneFrame } from './ProjectionPlaneFrame';
import { projectMeshesToPlane, type ProjectableMeshItem, type ProjectedEntity } from './ProjectedEntities';
import type { CutConvention } from './CutConventions';
import { buildVisibilityTester } from './HiddenLine';

/** A south elevation: looking +y, u = +x, v = +z; everything at y ≥ −4 is kept. */
const SOUTH: ProjectionPlaneFrame = projectionPlaneFrame({ position: [0, -10, 0], lookAt: [0, -5, 0], up: [0, 0, 1] });
const HALFSPACE: CutConvention = { kind: 'halfspace' };

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

function item(mesh: HalfEdgeMesh, matrix = new Matrix4()): ProjectableMeshItem {
    return { mesh, worldMatrix: matrix };
}

function project(
    items: ProjectableMeshItem[],
    frame = SOUTH,
    cut: CutConvention = HALFSPACE,
    caps: ProjectedEntity[] = [],
): ProjectedEntity[] {
    const build = buildVisibilityTester;
    return projectMeshesToPlane(items, frame, cut, build(items, frame, cut, [], caps));
}

const edges = (es: ProjectedEntity[]) => es.filter((e) => e.kind === 'edge');
const occluded = (es: ProjectedEntity[]) => edges(es).filter((e) => e.cutClass === 'occluded');

/** The (u, v) extent of a record's points. */
function extent(e: ProjectedEntity) {
    const us = e.points.map((p) => p.x);
    const vs = e.points.map((p) => p.y);
    return { u0: Math.min(...us), u1: Math.max(...us), v0: Math.min(...vs), v1: Math.max(...vs) };
}

describe('hidden-line removal — planar (ADR-097 P1)', () => {
    it('a lone box hides nothing: back edges coincide with front ones and stay visible', () => {
        const es = project([item(box([0, 0, 0], [2, 2, 2]))]);
        expect(edges(es).length).toBeGreaterThan(0);
        expect(occluded(es)).toHaveLength(0);
    });

    it('a box behind another is split exactly at the front box outline', () => {
        const front = box([0, 0, 0], [2, 2, 2]);
        const back = box([1, 4, 0.5], [3, 6, 1]);
        const es = project([item(front), item(back)]);
        const backIds = new Set([...back.halfEdges.keys()]);
        const hidden = occluded(es).filter((e) => backIds.has(e.sourceId));
        expect(hidden.length).toBeGreaterThan(0);
        // Every hidden piece lies inside the front box's footprint …
        for (const e of hidden) {
            const x = extent(e);
            expect(x.u0).toBeGreaterThanOrEqual(1 - 1e-12);
            expect(x.u1).toBeLessThanOrEqual(2 + 1e-12);
            expect(x.v0).toBeGreaterThanOrEqual(0.5 - 1e-12);
            expect(x.v1).toBeLessThanOrEqual(1 + 1e-12);
        }
        // … and the back box's top edges (z = 1, x ∈ [1, 3]) break at x = 2 exactly.
        const atTop = edges(es).filter((e) => backIds.has(e.sourceId) && e.points.every((p) => Math.abs(p.y - 1) < 1e-12));
        const breaks = atTop.flatMap((e) => e.points.map((p) => p.x)).filter((x) => x > 1.5 && x < 2.5);
        expect(breaks.length).toBeGreaterThan(0);
        expect(breaks.every((x) => Math.abs(x - 2) < 1e-12)).toBe(true);
        // The part beyond the front box is visible.
        expect(edges(es).some((e) => backIds.has(e.sourceId) && e.cutClass === 'solid' && extent(e).u1 > 2.5)).toBe(true);
    });

    it('does not hide the front box by the one behind it', () => {
        const front = box([0, 0, 0], [2, 2, 2]);
        const back = box([-1, 4, -1], [3, 6, 3]); // bigger, behind
        const es = project([item(front), item(back)]);
        const frontIds = new Set([...front.halfEdges.keys()]);
        expect(occluded(es).filter((e) => frontIds.has(e.sourceId))).toHaveLength(0);
    });

    it('lines that coincide with an occluder outline stay visible (the drafting convention)', () => {
        // The back box has the front box's outline exactly: every one of
        // its lines projects onto that outline, so none of it is hidden.
        const front = box([0, 0, 0], [2, 2, 2]);
        const back = box([0, 3, 0], [2, 5, 2]);
        const es = project([item(front), item(back)]);
        const backIds = new Set([...back.halfEdges.keys()]);
        expect(edges(es).some((e) => backIds.has(e.sourceId))).toBe(true);
        expect(occluded(es).filter((e) => backIds.has(e.sourceId))).toHaveLength(0);
    });

    it('a window stays see-through: edges behind the opening show, edges behind the wall hide', () => {
        // A 6 × 6 wall in the plane y = 0 with a 2 × 2 opening (its pane deleted).
        const wall = new HalfEdgeMesh();
        const sq = (h: number, cz: number) => [[-h, -h], [h, -h], [h, h], [-h, h]]
            .map(([x, z]) => wall.addVertex(new Vector3(x, 0, z + cz)));
        const o = sq(3, 3);
        for (let i = 0; i < 4; i++) wall.makeFaceEdge(o[i], o[(i + 1) % 4]);
        const inn = sq(1, 3);
        for (let i = 0; i < 4; i++) wall.makeFaceEdge(inn[i], inn[(i + 1) % 4]);
        const pane = [...wall.faces.values()].find((f) => f.innerLoops.length === 0);
        expect(pane).toBeDefined();
        wall.deleteEntities(new Set([pane!.id]));
        expect([...wall.faces.values()].some((f) => f.innerLoops.length === 1)).toBe(true);

        // A horizontal edge behind the wall, at z = 3, running x ∈ [−2.5, 2.5].
        const back = box([-2.5, 4, 2.9], [2.5, 5, 3.1]);
        const es = project([item(wall), item(back)]);
        const backIds = new Set([...back.halfEdges.keys()]);
        const mine = edges(es).filter((e) => backIds.has(e.sourceId) && Math.abs(e.points[0].y - 3.1) < 1e-12
            && e.points.every((p) => Math.abs(p.y - 3.1) < 1e-12));
        // Visible exactly across the opening, x ∈ [−1, 1]; hidden either side of it.
        const visible = mine.filter((e) => e.cutClass === 'solid' && extent(e).u1 - extent(e).u0 > 1e-6);
        expect(visible.length).toBeGreaterThan(0);
        for (const e of visible) {
            expect(extent(e).u0).toBeGreaterThanOrEqual(-1 - 1e-12);
            expect(extent(e).u1).toBeLessThanOrEqual(1 + 1e-12);
        }
        expect(visible.some((e) => Math.abs(extent(e).u0 + 1) < 1e-12 && Math.abs(extent(e).u1 - 1) < 1e-12)).toBe(true);
        expect(mine.some((e) => e.cutClass === 'occluded' && extent(e).u1 <= -1 + 1e-12)).toBe(true);
        expect(mine.some((e) => e.cutClass === 'occluded' && extent(e).u0 >= 1 - 1e-12)).toBe(true);
    });

    it('an open sheet and an inverted shell occlude like a solid (two-sided)', () => {
        const back = box([0.5, 4, 0.5], [1.5, 6, 1.5]);
        const backIds = new Set([...back.halfEdges.keys()]);
        const hiddenBy = (occluder: HalfEdgeMesh) =>
            occluded(project([item(occluder), item(back)])).filter((e) => backIds.has(e.sourceId)).length;
        const solid = hiddenBy(box([0, 0, 0], [2, 2, 2]));
        expect(solid).toBeGreaterThan(0);
        // A single square sheet at y = 1 covering the same outline.
        const sheet = new HalfEdgeMesh();
        const q = [[0, 0], [2, 0], [2, 2], [0, 2]].map(([x, z]) => sheet.addVertex(new Vector3(x, 1, z)));
        for (let i = 0; i < 4; i++) sheet.makeFaceEdge(q[i], q[(i + 1) % 4]);
        expect(hiddenBy(sheet)).toBe(solid);
        // The same box mirrored (a shell wound inside-out).
        const inverted = box([0, 0, 0], [2, 2, 2]);
        const mirror = new Matrix4().makeScale(-1, 1, 1).premultiply(new Matrix4().makeTranslation(2, 0, 0));
        expect(occluded(project([item(inverted, mirror), item(back)])).filter((e) => backIds.has(e.sourceId)).length).toBe(solid);
    });

    it('occluded vertices are marked, visible ones are not', () => {
        const front = box([0, 0, 0], [2, 2, 2]);
        const back = box([0.5, 4, 0.5], [1.5, 6, 1.5]); // entirely behind
        const es = project([item(front), item(back)]);
        const backVerts = new Set([...back.vertices.keys()]);
        const vs = es.filter((e) => e.kind === 'vertex' && backVerts.has(e.sourceId));
        expect(vs.length).toBe(8);
        expect(vs.every((e) => e.cutClass === 'occluded')).toBe(true);
        const frontVerts = new Set([...front.vertices.keys()]);
        expect(es.filter((e) => e.kind === 'vertex' && frontVerts.has(e.sourceId)).every((e) => e.cutClass !== 'occluded')).toBe(true);
    });

    it('an instance occludes with its transform', () => {
        const mesh = box([0, 0, 0], [2, 2, 2]);
        const back = box([0.5, 10, 0.5], [1.5, 12, 1.5]);
        // Without the move, nothing covers the back box.
        expect(occluded(project([item(mesh, new Matrix4().makeTranslation(10, 0, 0)), item(back)]))).toHaveLength(0);
        const es = project([item(mesh), item(back)]);
        expect(occluded(es).length).toBeGreaterThan(0);
    });

    it('the cut removes occluders in front of it (halfspace)', () => {
        // The front box straddles the camera plane at y = −5; its kept part is y ∈ [−5, −4].
        const front = box([0, -8, 0], [2, -4, 2]);
        const back = box([0.5, 0, 0.5], [1.5, 2, 1.5]);
        const es = project([item(front), item(back)]);
        // The kept slice of the front box still covers the back box.
        const backIds = new Set([...back.halfEdges.keys()]);
        expect(occluded(es).some((e) => backIds.has(e.sourceId))).toBe(true);
        // Moved wholly in front of the plane, it occludes nothing.
        const gone = box([0, -9, 0], [2, -6, 2]);
        expect(occluded(project([item(gone), item(back)])).filter((e) => backIds.has(e.sourceId))).toHaveLength(0);
    });

    it('overhead and cut marks are exempt; the plan slab keeps only what is below the cut as occluders', () => {
        // Plan at z = 1 (slab ±0.5): a roof slab above the band over a box below it.
        const plan = projectionPlaneFrame({ position: [0, 0, 10], lookAt: [0, 0, 1], up: [0, 1, 0] });
        const slab: CutConvention = { kind: 'slab', lower: -0.5, upper: 0.5 };
        const low = box([0, 0, 0], [2, 2, 0.25]);
        const roof = box([-1, -1, 3], [3, 3, 3.5]);
        const es = project([item(low), item(roof)], plan, slab);
        // The roof (overhead) does not hide the box below.
        const lowIds = new Set([...low.halfEdges.keys()]);
        expect(occluded(es).filter((e) => lowIds.has(e.sourceId))).toHaveLength(0);
        // And nothing overhead or cut is ever occluded.
        expect(edges(es).filter((e) => e.cutClass === 'occluded').every((e) => !lowIds.has(e.sourceId))).toBe(true);
        expect(edges(es).some((e) => e.cutClass === 'above')).toBe(true);
    });

    it('a section cap hides what lies behind the cut inside the material', () => {
        const back = box([0.5, 4, 0.5], [1.5, 6, 1.5]);
        // A range cut at s = −6 (y = 1) with a cap covering u, v ∈ [0, 2].
        const cut: CutConvention = { kind: 'range', cutAt: -6, near: 0, far: null };
        const cap: ProjectedEntity = {
            id: 'pe:fill:s:0', kind: 'cut-fill', sourceId: 's', sourceType: 'face', cutClass: 'cut', exact: false,
            points: [new Vector2(0, 0), new Vector2(2, 0), new Vector2(2, 2), new Vector2(0, 2)], holes: [],
        };
        const es = project([item(back)], SOUTH, cut, [cap]);
        expect(occluded(es).length).toBeGreaterThan(0);
        expect(edges(es).filter((e) => e.cutClass === 'solid')).toHaveLength(0);
        // A cap with a hole lets the edges seen through the hole show.
        const holed: ProjectedEntity = { ...cap, holes: [[new Vector2(0.25, 0.25), new Vector2(1.75, 0.25), new Vector2(1.75, 1.75), new Vector2(0.25, 1.75)]] };
        const seen = project([item(back)], SOUTH, cut, [holed]);
        expect(edges(seen).filter((e) => e.cutClass === 'solid').length).toBeGreaterThan(0);
    });

    it('is exact at building scale on a tilted, off-origin frame', () => {
        const off = new Vector3(4200, -3100, 250);
        const tilt = new Matrix4().makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.7);
        const place = new Matrix4().makeTranslation(off.x, off.y, off.z).multiply(tilt);
        const front = box([0, 0, 0], [20, 20, 20]);
        const back = box([10, 40, 5], [30, 60, 10]);
        // The camera looks along the tilted +y, from well in front.
        const eye = new Vector3(0, -100, 0).applyMatrix4(place);
        const at = new Vector3(0, -50, 0).applyMatrix4(place);
        const up = new Vector3(0, 0, 1).applyMatrix4(tilt);
        const frame = projectionPlaneFrame({ position: eye.toArray() as [number, number, number], lookAt: at.toArray() as [number, number, number], up: up.toArray() as [number, number, number] });
        const es = project([item(front, place), item(back, place)], frame);
        const backIds = new Set([...back.halfEdges.keys()]);
        const hidden = occluded(es).filter((e) => backIds.has(e.sourceId));
        expect(hidden.length).toBeGreaterThan(0);
        // The break sits on the front box's side x = 20 (u = 20 in this frame's local coordinates).
        const u20 = new Vector3(20, 0, 0).applyMatrix4(place).sub(new Vector3(...frame.O)).dot(new Vector3(...frame.u));
        const breaks = hidden.flatMap((e) => e.points.map((p) => p.x));
        expect(breaks.some((x) => Math.abs(x - u20) < 1e-9 * 5000)).toBe(true);
    });
});
