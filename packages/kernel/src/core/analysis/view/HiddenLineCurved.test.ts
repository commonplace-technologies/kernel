/**
 * ADR-097 P2a — hidden-line removal on curved faces: exact silhouettes of
 * rail-pair faces, and breaks against curved occluders measured on the
 * true surface (a cylinder's silhouette, a disc's rim), not on its
 * tessellation.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector2, Vector3 } from '../../math/linear';

import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../../half-edge/CuboidBuilder';
import { projectionPlaneFrame, type ProjectionPlaneFrame } from './ProjectionPlaneFrame';
import { projectMeshesToPlane, type ProjectableMeshItem, type ProjectedEntity } from './ProjectedEntities';
import type { CutConvention } from './CutConventions';
import { buildVisibilityTester } from './HiddenLine';
import { validateMesh } from '../../half-edge/MeshValidator';
import { projectPointToRuledUV } from '../../half-edge/PointLocation';
import { tagWindowPanesAsHostPatch } from '../../half-edge/WindowPaneHostPatch';
import { loadHostPatchImpl } from '../../half-edge/HostPatchCore';
import { cylinderWall, surfaceAt } from '../../bsp/TessellationGateway.hostPatch.testutil';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from '../../half-edge/MeshSurfaceTrimEdges';

/** A south elevation: looking +y, u = +x, v = +z. */
const SOUTH: ProjectionPlaneFrame = projectionPlaneFrame({ position: [0, -20, 0], lookAt: [0, -10, 0], up: [0, 0, 1] });
/** A plan: looking −z, u = +x, v = +y. */
const PLAN: ProjectionPlaneFrame = projectionPlaneFrame({ position: [0, 0, 20], lookAt: [0, 0, 10], up: [0, 1, 0] });
const HALFSPACE: CutConvention = { kind: 'halfspace' };

/** A closed cylinder (monogon wall, two disc caps) on the z axis, optionally tapered. */
function cylinder(r: number, h: number, scale = 1): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), r, new Vector3(0, 0, 1));
    const bottom = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, h, undefined, scale);
    closeBottomFromNullFaceLoop(mesh, bottom);
    return mesh;
}

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

const item = (mesh: HalfEdgeMesh, matrix = new Matrix4()): ProjectableMeshItem => ({ mesh, worldMatrix: matrix });

/**
 * A cylinder turned about its axis so its seam pillar (an edge, drawn as
 * such) is off the silhouettes: a silhouette ON the pillar is that edge
 * and is not repeated.
 */
const turned = (mesh: HalfEdgeMesh, matrix = new Matrix4()): ProjectableMeshItem =>
    item(mesh, matrix.clone().multiply(new Matrix4().makeRotationZ(0.4)));

function project(items: ProjectableMeshItem[], frame = SOUTH, cut: CutConvention = HALFSPACE): ProjectedEntity[] {
    const build = buildVisibilityTester;
    return projectMeshesToPlane(items, frame, cut, build(items, frame, cut, [], []));
}

const silhouettes = (es: ProjectedEntity[]) => es.filter((e) => e.kind === 'silhouette');

/** The records of one source edge, in order along it. */
const runsOf = (es: ProjectedEntity[], match: (e: ProjectedEntity) => boolean) => es.filter(match);

/** Horizontal edges at height v (a box's front edge), with their classes. */
function horizontalAt(es: ProjectedEntity[], v: number): ProjectedEntity[] {
    return es.filter((e) => e.kind === 'edge' && e.points.every((p) => Math.abs(p.y - v) < 1e-9)
        && Math.abs(e.points[0].x - e.points[e.points.length - 1].x) > 1e-9);
}

beforeAll(async () => { await loadHostPatchImpl(); });

describe('hidden-line removal — curved faces (ADR-097 P2a)', () => {
    it('a cylinder in elevation has two exact silhouette rulings at u = ±r', () => {
        const es = project([turned(cylinder(2, 4))]);
        const sil = silhouettes(es);
        expect(sil).toHaveLength(2);
        const us = sil.map((s) => {
            expect(s.exact).toBe(true);
            expect(s.points).toHaveLength(2);
            expect(s.cutClass).toBe('solid');
            expect(Math.abs(s.points[0].x - s.points[1].x)).toBeLessThan(1e-9);
            const vs = s.points.map((p) => p.y).sort((a, b) => a - b);
            expect(vs[0]).toBeCloseTo(0, 9);
            expect(vs[1]).toBeCloseTo(4, 9);
            return s.points[0].x;
        }).sort((a, b) => a - b);
        expect(us[0]).toBeCloseTo(-2, 9);
        expect(us[1]).toBeCloseTo(2, 9);
    });

    it('a frustum\'s silhouettes run from the base rim to the top rim, exactly', () => {
        const es = project([turned(cylinder(2, 4, 0.5))]);
        const sil = silhouettes(es);
        expect(sil).toHaveLength(2);
        for (const s of sil) {
            expect(s.exact).toBe(true);
            const [lo, hi] = [...s.points].sort((a, b) => a.y - b.y);
            expect(Math.abs(lo.x)).toBeCloseTo(2, 9);
            expect(Math.abs(hi.x)).toBeCloseTo(1, 9);
            expect(lo.y).toBeCloseTo(0, 9);
            expect(hi.y).toBeCloseTo(4, 9);
        }
    });

    it('a cylinder seen along its axis has no silhouette (its rims are its outline)', () => {
        expect(silhouettes(project([item(cylinder(2, 4))], PLAN))).toHaveLength(0);
    });

    it('a lone cylinder hides only its seam pillar, which the turn puts on the far side', () => {
        const es = project([turned(cylinder(2, 4))]);
        // The rims project onto v = 0 and v = 4: their far halves coincide
        // with the near halves in projection and, lying on the wall's
        // outline, stay visible (D3). The pillar at θ = 0.4 is behind.
        const hidden = es.filter((e) => e.cutClass === 'occluded');
        expect(hidden).toHaveLength(1);
        expect(hidden[0].kind).toBe('edge');
        for (const p of hidden[0].points) expect(p.x).toBeCloseTo(2 * Math.cos(0.4), 9);
        // Its ends are on the rims — the outline — and stay visible.
        expect(es.filter((e) => e.kind === 'vertex').every((e) => e.cutClass === 'solid')).toBe(true);
    });

    it('a box behind a cylinder breaks exactly on the true silhouette, not the facets', () => {
        const es = project([item(cylinder(2, 4)), item(box([-4, 5, 1], [4, 6, 2]))]);
        for (const v of [1, 2]) {
            const pieces = horizontalAt(es, v).filter((e) => e.points.some((p) => Math.abs(p.x) <= 4));
            const hidden = pieces.filter((e) => e.cutClass === 'occluded');
            expect(hidden.length).toBeGreaterThan(0);
            const xs = hidden.flatMap((e) => e.points.map((p) => p.x));
            expect(Math.min(...xs)).toBeCloseTo(-2, 9);
            expect(Math.max(...xs)).toBeCloseTo(2, 9);
        }
    });

    it('the breaks are exact wherever the seam is: a ray grazing a silhouette meets two roots in one cell', () => {
        // Near a silhouette the line of sight meets the wall at two u
        // closer than a root-grid cell, with no sign change between them.
        for (const turn of [0, 0.1, 0.4, 1.3, 2.9]) {
            const es = project([
                item(cylinder(2, 4), new Matrix4().makeRotationZ(turn)),
                item(box([-4, 5, 1], [4, 6, 2])),
            ]);
            const hidden = horizontalAt(es, 1).filter((e) => e.cutClass === 'occluded');
            const xs = hidden.flatMap((e) => e.points.map((p) => p.x));
            expect(Math.min(...xs)).toBeCloseTo(-2, 9);
            expect(Math.max(...xs)).toBeCloseTo(2, 9);
        }
    });

    it('a box behind a disc breaks on the true circle', () => {
        // A disc of radius 2 in the plane y = 0, facing south; a box edge
        // at z = 1 behind it is hidden for |x| < √3.
        const disc = new HalfEdgeMesh();
        disc.makeCircleEdge(new Vector3(0, 0, 0), 2, new Vector3(0, 1, 0));
        const es = project([item(disc), item(box([-4, 5, 1], [4, 6, 3]))]);
        // The box's front and back bottom edges both project to v = 1.
        const hidden = horizontalAt(es, 1).filter((e) => e.cutClass === 'occluded');
        expect(hidden).toHaveLength(2);
        for (const e of hidden) {
            const xs = e.points.map((p) => p.x);
            expect(Math.min(...xs)).toBeCloseTo(-Math.sqrt(3), 9);
            expect(Math.max(...xs)).toBeCloseTo(Math.sqrt(3), 9);
        }
    });

    it('a silhouette is hidden where a box in front covers it, with exact breaks', () => {
        const es = project([turned(cylinder(2, 4)), item(box([1, -6, 1], [3, -5, 2]))]);
        const right = silhouettes(es).filter((s) => s.points[0].x > 0);
        expect(right).toHaveLength(3);
        const hidden = right.filter((s) => s.cutClass === 'occluded');
        expect(hidden).toHaveLength(1);
        const vs = hidden[0].points.map((p) => p.y).sort((a, b) => a - b);
        expect(vs[0]).toBeCloseTo(1, 9);
        expect(vs[1]).toBeCloseTo(2, 9);
        expect(right.every((s) => s.exact)).toBe(true);
    });

    it('a cylinder in front of a cylinder: the far one is broken on the near one\'s silhouette', () => {
        const near = cylinder(1, 4);
        const far = cylinder(1, 4);
        const es = project([turned(near), turned(far, new Matrix4().makeTranslation(1, 6, 0))]);
        // The far cylinder's left silhouette (u = 0) is behind the near
        // one (|u| < 1), its right one (u = 2) is clear.
        const farSil = silhouettes(es).filter((s) => s.points[0].x > -0.5);
        const hiddenLeft = farSil.filter((s) => Math.abs(s.points[0].x) < 1e-9);
        expect(hiddenLeft.every((s) => s.cutClass === 'occluded')).toBe(true);
        const right = farSil.filter((s) => Math.abs(s.points[0].x - 2) < 1e-9);
        expect(right).toHaveLength(1);
        expect(right[0].cutClass).toBe('solid');
        // The near right silhouette (u = 1) coincides with nothing: visible.
        const nearRight = silhouettes(es).filter((s) => Math.abs(s.points[0].x - 1) < 1e-9);
        expect(nearRight.map((s) => s.cutClass)).toEqual(['solid']);
    });

    it('instances: a rotated, scaled, off-origin cylinder keeps exact silhouettes', () => {
        const m = new Matrix4().makeTranslation(300, 400, 20)
            .multiply(new Matrix4().makeRotationZ(0.7))
            .multiply(new Matrix4().makeScale(3, 3, 3));
        const frame = projectionPlaneFrame({ position: [300, 380, 20], lookAt: [300, 390, 20], up: [0, 0, 1] });
        const sil = silhouettes(project([turned(cylinder(2, 4), m)], frame));
        expect(sil).toHaveLength(2);
        const us = sil.map((s) => s.points[0].x).sort((a, b) => a - b);
        expect(us[0]).toBeCloseTo(-6, 7);
        expect(us[1]).toBeCloseTo(6, 7);
        for (const s of sil) {
            const vs = s.points.map((p) => p.y).sort((a, b) => a - b);
            expect(vs[0]).toBeCloseTo(0, 7);
            expect(vs[1]).toBeCloseTo(12, 7);
        }
    });

    it('snap scenes and the drawing treat silhouettes as edges (2D check)', () => {
        const es = project([turned(cylinder(2, 4))]);
        for (const s of silhouettes(es)) expect(s.points.every((p) => p instanceof Vector2)).toBe(true);
        expect(runsOf(es, (e) => e.kind === 'silhouette' && e.sourceType === 'face')).toHaveLength(2);
    });

    it('a twisted face\'s silhouette: every traced point is on the surface and on N · n = 0', () => {
        // The hypar S(u, v) = (10u, 10v, 5uv), i.e. z = xy / 20, with
        // normal ∝ (−y/20, −x/20, 1). Seen along d = (0, cos α, sin α)
        // with tan α = 1/4, N · d = 0 on the line x = 5.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 5));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
        mesh.makeFaceEdge(v4, v1);
        const alpha = Math.atan(0.25);
        const d = new Vector3(0, Math.cos(alpha), Math.sin(alpha));
        const eye = new Vector3(5, 5, 1).addScaledVector(d, -40);
        const frame = projectionPlaneFrame({ position: eye.toArray() as [number, number, number], lookAt: [5, 5, 1], up: [0, 0, 1] });
        const items = [item(mesh)];
        const tester = buildVisibilityTester(items, frame, HALFSPACE, [], []);
        const sil = tester.silhouettes(items[0]);
        expect(sil.length).toBeGreaterThan(0);
        let count = 0;
        for (const s of sil) {
            expect(s.exact).toBe(false);
            for (const p of s.points) {
                expect(Math.abs(p.z - p.x * p.y / 20)).toBeLessThan(1e-9);
                const N = new Vector3(-p.y / 20, -p.x / 20, 1);
                expect(Math.abs(N.dot(d)) / N.length()).toBeLessThan(1e-9);
                count++;
            }
        }
        expect(count).toBeGreaterThan(10);
        // It spans the face, rail to rail.
        const ys = sil.flatMap((s) => s.points.map((p) => p.y));
        expect(Math.min(...ys)).toBeLessThan(0.1);
        expect(Math.max(...ys)).toBeGreaterThan(9.9);
    });

    it('a window across the silhouette gaps it exactly at the window\'s sill and head', () => {
        // A window erased from a cylinder wall (a sheet hole), straddling
        // the west silhouette (θ = π), sill at v = 0.3, head at v = 0.7.
        const wall = cylinderWall('c', 2, 4);
        const west = projectPointToRuledUV(new Vector3(-2, 0, 2), wall.host)!;
        const w = { u0: west.u - 0.05, u1: west.u + 0.05, v0: 0.3, v1: 0.7 };
        const { mesh, host } = wall;
        const corners = [surfaceAt(host, w.u0, w.v0), surfaceAt(host, w.u1, w.v0), surfaceAt(host, w.u1, w.v1), surfaceAt(host, w.u0, w.v1)];
        const verts = corners.map((p) => mesh.addVertex(p));
        const before = new Set(mesh.faces.keys());
        for (let i = 0; i < 4; i++) {
            for (const seg of sketchDrawSegment(mesh, verts[i], verts[(i + 1) % 4])) {
                retagEdgeAsSurfaceTrim(mesh, seg, mesh.faces.get(host.id)!);
            }
        }
        const fresh = [...mesh.faces.values()].filter((f) => !before.has(f.id));
        tagWindowPanesAsHostPatch(mesh, host, fresh);
        mesh.deleteEntities(new Set([fresh[0].id]));
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.get(host.id)!.innerLoops).toHaveLength(1);

        const sil = silhouettes(project([item(mesh)])).filter((e) => e.points[0].x < 0);
        expect(sil).toHaveLength(2);
        const spans = sil.map((e) => e.points.map((p) => p.y).sort((a, b) => a - b)).sort((a, b) => a[0] - b[0]);
        // The wall's v runs along the axis; which rail is v = 0 is the
        // builder's choice, so compare as the set {0.3, 0.7} × H.
        expect(spans[0][0]).toBeCloseTo(0, 9);
        expect(spans[1][1]).toBeCloseTo(4, 9);
        expect(spans[0][1]).toBeCloseTo(1.2, 6);
        expect(spans[1][0]).toBeCloseTo(2.8, 6);
        for (const e of sil) {
            expect(e.exact).toBe(true);
            for (const p of e.points) expect(p.x).toBeCloseTo(-2, 9);
        }
    });
});

