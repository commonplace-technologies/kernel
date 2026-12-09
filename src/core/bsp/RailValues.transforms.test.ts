/**
 * ADR-108 K4 — the new by-value rail kinds (rational and general-degree
 * Béziers, the trim rim of an Offset bump's side) through every reader that
 * stores or moves them: save / load (exact), a rigid bake, the compositor's
 * instance placement (a similarity), the gizmo's carry, and a mirror of a
 * trim rim. Each is checked against the image of the points the surface
 * had before, so a wrong transform cannot confirm itself.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { railValueFromJSON, railValueToJSON, type RailCurveValueJSON } from '../half-edge/EdgeCurve';
import { carryGeometryWithVertices, carryWouldStretch } from '../half-edge/CarryTransform';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { placeMeshForCompose } from '../scene/PlaceMesh';
import { cloneRailValue, railPairPoint, railPoint, type RailPairValue, type RailTrimRim } from '../math/RailPairSurface';
import { trimRimImage } from '../math/RailValueTransform';
import { meshDifference } from './MeshBoolean';
import { frameBox } from './GridSolids.testutil';
import { FRAMES, bezierWallPrism } from './BezierWallSolids.testutil';
import { bumpedCylinder, slabAbove } from './BumpWallSolids.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

const T = 300_000;

/** A Boolean result holding `trimmed-rail` faces of the new kinds. */
function refitted(which: 'bump' | 'rational'): { mesh: HalfEdgeMesh; scale: number } {
    if (which === 'bump') {
        const c = bumpedCylinder(1, 1);
        const r = meshDifference(c.mesh, slabAbove(c), { refitCurvedFaces: true });
        if (!r.ok) throw new Error('Boolean failed');
        return { mesh: r.mesh, scale: c.host.scale };
    }
    const s = bezierWallPrism(FRAMES[1], 'rational-bezier-cubic');
    const r = meshDifference(s.mesh, frameBox(FRAMES[1], new Vector3(1.2, 2, 1), new Vector3(2.2, 7, 4)), { refitCurvedFaces: true });
    if (!r.ok) throw new Error('Boolean failed');
    return { mesh: r.mesh, scale: s.scale };
}

const GRID: Array<[number, number]> = [];
for (let i = 0; i <= 6; i++) for (const v of [0, 0.4, 1]) GRID.push([i / 6, v]);

/** The carried surfaces' points, per face id. */
function surfacePoints(mesh: HalfEdgeMesh): Map<string, Vector3[]> {
    const out = new Map<string, Vector3[]>();
    for (const f of mesh.faces.values()) {
        if (f.surface.kind !== 'trimmed-rail') continue;
        const rails = f.surface.rails;
        out.set(f.id, GRID.map(([u, v]) => railPairPoint(rails, u, v)));
    }
    return out;
}

function expectImage(before: Map<string, Vector3[]>, after: HalfEdgeMesh, m: Matrix4, tol: number): void {
    const now = surfacePoints(after);
    expect(now.size).toBe(before.size);
    for (const [id, pts] of before) {
        const got = now.get(id)!;
        pts.forEach((p, i) => expect(got[i].distanceTo(p.clone().applyMatrix4(m))).toBeLessThanOrEqual(tol));
    }
}

const RIGID = new Matrix4().compose(new Vector3(41, -17, 9), new Quaternion().setFromAxisAngle(new Vector3(2, -1, 3).normalize(), 0.8), new Vector3(1, 1, 1));
const SIMILAR = new Matrix4().compose(new Vector3(-12, 30, 5), new Quaternion().setFromAxisAngle(new Vector3(-1, 4, 2).normalize(), 1.3), new Vector3(2.5, 2.5, 2.5));

describe.each(['bump', 'rational'] as const)('ADR-108 K4 — %s rails by value through the transforms', (which) => {
    it('save / load is exact', () => {
        const { mesh } = refitted(which);
        const before = surfacePoints(mesh);
        expect(before.size).toBeGreaterThan(0);
        const back = new HalfEdgeMesh();
        back.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect(validateMesh(back, '+1', { expectClosed: true })).toEqual([]);
        expectImage(before, back, new Matrix4(), 0);
    }, T);

    it('a rigid bake moves the surfaces with the solid', () => {
        const { mesh, scale } = refitted(which);
        const before = surfacePoints(mesh);
        bakeRigidTransform(mesh, RIGID);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expectImage(before, mesh, RIGID, 1e-9 * (scale + 60));
    }, T);

    it('the compositor places them under a similarity (radius and offset scale with it)', () => {
        const { mesh, scale } = refitted(which);
        const before = surfacePoints(mesh);
        const placed = placeMeshForCompose(mesh, SIMILAR);
        expect(validateMesh(placed, '+1', { expectClosed: true })).toEqual([]);
        expectImage(before, placed, SIMILAR, 1e-9 * 2.5 * (scale + 60));
    }, T);

    it('the gizmo carries them under a similarity', () => {
        const { mesh, scale } = refitted(which);
        const before = surfacePoints(mesh);
        const ids = new Set([...mesh.vertices.keys()]);
        for (const v of mesh.vertices.values()) v.position.applyMatrix4(SIMILAR);
        expect(carryGeometryWithVertices(mesh, ids, SIMILAR).stretched).toBe(0);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expectImage(before, mesh, SIMILAR, 1e-9 * 2.5 * (scale + 60));
    }, T);
});

describe('the compositor places a Bézier edge once (found by ADR-108 K4)', () => {
    // Twins share one curve object; the placement moved a Bézier's control
    // points once per half-edge, so a placed Context's Bézier wall was
    // drawn and composed in the wrong place.
    it.each(['rational-bezier-cubic', 'bezier-general', 'rational-bezier-general'] as const)('%s: the placed solid is the image of the solid', (kind) => {
        const s = bezierWallPrism(FRAMES[1], kind);
        const placed = placeMeshForCompose(s.mesh, SIMILAR);
        expect(validateMesh(placed, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.abs(computeSignedVolume(placed) - 2.5 ** 3 * computeSignedVolume(s.mesh)) / (2.5 ** 3 * s.volume)).toBeLessThan(1e-3);
        const he = [...placed.halfEdges.values()].find((h) => h.curve.type === kind)!;
        const src = [...s.mesh.halfEdges.values()].find((h) => h.curve.type === kind)!;
        const ctrl = (c: typeof he.curve) => (c as { controls: Vector3[] }).controls;
        ctrl(src.curve).forEach((p, i) => expect(ctrl(he.curve)[i].distanceTo(p.clone().applyMatrix4(SIMILAR))).toBeLessThan(1e-9 * 2.5 * (s.scale + 100)));
    });
});

describe('ADR-108 K4 — an uneven scale', () => {
    const UNEVEN = new Matrix4().makeScale(1, 1.6, 0.8).setPosition(3, -2, 1);
    it('carries a rational wall (a rational Bézier is affine-invariant)', () => {
        const { mesh, scale } = refitted('rational');
        const before = surfacePoints(mesh);
        const ids = new Set([...mesh.vertices.keys()]);
        for (const v of mesh.vertices.values()) v.position.applyMatrix4(UNEVEN);
        expect(carryGeometryWithVertices(mesh, ids, UNEVEN).stretched).toBe(0);
        expectImage(before, mesh, UNEVEN, 1e-9 * 2 * scale);
    }, T);

    it('is refused for a raised circle\'s side: it would no longer be its wall\'s offset', () => {
        const { mesh } = refitted('bump');
        const ids = new Set([...mesh.vertices.keys()]);
        expect(carryWouldStretch(mesh, ids, UNEVEN)).toBeGreaterThan(0);
    }, T);
});

describe('ADR-108 K4 — a trim rim under a mirror', () => {
    it('negates its offset, and is the mirror image of the rim', () => {
        const { mesh, scale } = refitted('bump');
        const rims: RailTrimRim[] = [];
        for (const f of mesh.faces.values()) {
            if (f.surface.kind !== 'trimmed-rail') continue;
            for (const r of [f.surface.rails.railA, f.surface.rails.railB]) if (r.type === 'trim-rim') rims.push(r);
        }
        expect(rims.some((r) => r.uvCurve.type === 'developed-arc' && r.offset !== 0)).toBe(true);
        const M = new Matrix4().makeScale(-1, 1, 1).premultiply(RIGID);
        for (const rim of rims) {
            // Host rails moved by the same map, the arcs by their points.
            const image = trimRimImage(rim, M, (r) => mirroredRail(r, M));
            expect(image).not.toBeNull();
            expect(image!.offset).toBeCloseTo(-rim.offset, 12);
            for (let i = 0; i <= 12; i++) {
                const t = i / 12;
                expect(railPoint(image!, t).distanceTo(railPoint(rim, t).applyMatrix4(M))).toBeLessThan(1e-9 * scale);
            }
        }
    }, T);
});

/** A host rail's image under any affine `m`, built from its points (an arc
 * through its center, start and the image of its frame). */
function mirroredRail(r: Parameters<typeof cloneRailValue>[0], m: Matrix4) {
    const c = cloneRailValue(r);
    if (c.type === 'arc') {
        const lin = new Matrix4().extractRotation(m);
        const det = m.determinant();
        c.center.applyMatrix4(m);
        c.refAxis.applyMatrix4(lin).normalize();
        c.normal.applyMatrix4(lin).normalize();
        // A reflection turns `n × refAxis` into `−(Ln × L·refAxis)`: the
        // normal is negated, the angles kept.
        if (det < 0) c.normal.negate();
        return c;
    }
    if (c.type === 'segment') { c.a.applyMatrix4(m); c.b.applyMatrix4(m); return c; }
    return null;
}

describe('ADR-108 K4 — the rail JSON', () => {
    it('round-trips every new kind exactly, and refuses a corrupt one', () => {
        const { mesh } = refitted('bump');
        const rails: RailPairValue[] = [];
        for (const f of mesh.faces.values()) if (f.surface.kind === 'trimmed-rail') rails.push(f.surface.rails);
        const s = bezierWallPrism(FRAMES[0], 'rational-bezier-general');
        const wall = s.wall.surface;
        if (wall.kind !== 'ruled') throw new Error('not ruled');
        const all = [...rails.flatMap((r) => [r.railA, r.railB]), wall.railA.curve as never];
        for (const c of all) {
            const back = railValueFromJSON(JSON.parse(JSON.stringify(railValueToJSON(c))))!;
            expect(back.type).toBe(c.type);
            for (const t of [0, 0.3, 0.77, 1]) expect(railPoint(back, t).distanceTo(railPoint(c, t))).toBe(0);
        }
        const bad = (j: unknown) => expect(railValueFromJSON(j as RailCurveValueJSON)).toBeNull();
        bad({ type: 'rational-bezier-cubic', controls: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]], weights: [1, -1, 1, 1] });
        bad({ type: 'rational-bezier-general', controls: [[0, 0, 0], [1, 0, 0]], weights: [1] });
        bad({ type: 'bezier-general', controls: [[0, 0, 0]] });
        bad({ type: 'trim-rim', host: { railA: { type: 'segment', a: [0, 0, 0], b: [1, 0, 0] }, railB: { type: 'segment', a: [0, 1, 0], b: [1, 1, 0] } }, uvCurve: { type: 'geodesic-circle', center: [0.5, 0.5], radius: 0.1, startAngle: 0, sweepAngle: 6.28 }, offset: 0 });
        bad({ type: 'trim-rim', host: { railA: { type: 'segment', a: [0, 0, 0], b: [1, 0, 0] } }, uvCurve: { type: 'uv-line', start: [0, 0], end: [1, 0] }, offset: 0 });
    }, T);
});
