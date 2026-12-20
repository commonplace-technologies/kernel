/**
 * ADR-107 slice 1 — the ellipse edge on wires and flat faces, through the
 * kernel.
 *
 * Every fixture is a box with a circle imprinted on its top (a disc in a
 * hole of the top face), placed in a frame, and then the circle's one vertex
 * is scaled unevenly in the top's plane: the carry (`CarryTransform`) turns
 * the circle into an ellipse edge. Ground truth never comes from the code
 * under test: a point `q` is on the ellipse exactly when `S⁻¹·F⁻¹·q` lies on
 * the original circle (radius `r` about the origin in the box's own
 * `z = 0` plane), and its area is `π·r·(k·r)`.
 *
 * Three frames: axis-aligned at the origin; rotated and skewed (the stretch
 * runs at 30° to the box, so the ellipse's axes are not the box's) off the
 * origin; building scale, tilted, off the origin.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Ray, Vector3 } from '../math/linear';

import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { normalizeArcBasis, type ArcCurve, type EllipseCurve, edgeCurveFromJSON, type EdgeCurveJSON } from './EdgeCurve';
import { carryGeometryWithVertices } from './CarryTransform';
import { computeSignedVolume, validateMesh, checkEllipseEdges } from './MeshValidator';
import { computeFaceSurfaceArea } from './FaceArea';
import { faceFillTriangles } from './FaceFillTriangles';
import { tessellateHalfEdge, sampleHalfEdgeUniform, sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { raycastFace } from './RuledSurface';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { planOffset } from './OffsetPlan';
import { offsetWall } from './OffsetWall';
import { halfEdgeCurveLength } from './CurvedEdgeGeometry';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { consistentArcs, reconcileArcs } from '../commands/CurveReconciler';
import { intersectCurves } from '../math/CurveIntersection';
import { intersectCurveFace } from '../math/CurveSurfaceIntersection';
import { ellipseLength, pointOnEllipse } from '../math/EllipseMath';
import { deviationOf } from './RenderDeviation';
import { rewriteCurveRecord } from './EdgeCurveCopy.testutil';

interface Frame {
    name: string;
    /** Box frame: rotation + translation. */
    F: Matrix4;
    /** Size factor. */
    s: number;
    /** Direction of the stretch in the box's own xy plane (radians). */
    phi: number;
}

const FRAMES: Frame[] = [
    { name: 'axis-aligned, at the origin', F: new Matrix4(), s: 1, phi: 0 },
    {
        name: 'rotated, stretched at 30°, off-origin',
        F: new Matrix4().makeRotationAxis(new Vector3(0.31, -0.52, 0.79).normalize(), 1.1).setPosition(13.7, -4.2, 6.9),
        s: 1, phi: Math.PI / 6,
    },
    {
        name: 'building scale, tilted, off-origin',
        F: new Matrix4().makeRotationAxis(new Vector3(-0.4, 0.3, 0.86).normalize(), -0.7).setPosition(250, -130, 12),
        s: 20, phi: 1.2,
    },
];

const K = 1.8;

interface Scene {
    mesh: HalfEdgeMesh;
    top: Face;
    disc: Face;
    rim: Vertex;
    r: number;
    /** World map of the stretch. */
    M: Matrix4;
    /** World → the box's own frame, unstretched. */
    toCircle: Matrix4;
    /** Distance of `q` from the ellipse, measured in the source circle (× k for a bound in world units). */
    residual(q: Vector3): number;
    /** The box frame's point at local (x, y, z). */
    world(x: number, y: number, z?: number): Vector3;
    scale: number;
}

function stretchLocal(phi: number, k: number): Matrix4 {
    const d = new Vector3(Math.cos(phi), Math.sin(phi), 0);
    const m = k - 1;
    return new Matrix4().set(
        1 + m * d.x * d.x, m * d.x * d.y, 0, 0,
        m * d.y * d.x, 1 + m * d.y * d.y, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
    );
}

function scene(f: Frame, k = K): Scene {
    const mesh = new HalfEdgeMesh();
    const s = f.s;
    addCuboidShell(mesh, { min: new Vector3(-6 * s, -4 * s, -2 * s), max: new Vector3(6 * s, 4 * s, 0) });
    const top = [...mesh.faces.values()].find((face) => mesh.getFaceVertices(face).every((v) => Math.abs(v.position.z) < 1e-9))!;
    const r = 2 * s;
    const arc: ArcCurve = normalizeArcBasis({
        type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: r,
        startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    const imprint = mesh.imprintMonogon(top, new Vector3(r, 0, 0), arc, { kind: 'planar' });
    const disc = imprint.disc;
    bakeRigidTransform(mesh, f.F);
    const S = stretchLocal(f.phi, k);
    const Finv = f.F.clone().invert();
    const M = f.F.clone().multiply(S).multiply(Finv);
    const rim = mesh.getFaceVertices(mesh.faces.get(disc.id)!)[0];
    const toCircle = S.clone().invert().multiply(Finv);
    return {
        mesh,
        top: mesh.faces.get(top.id)!,
        disc: mesh.faces.get(disc.id)!,
        rim,
        r,
        M,
        toCircle,
        residual: (q) => {
            const p = q.clone().applyMatrix4(toCircle);
            return Math.hypot(p.z, Math.hypot(p.x, p.y) - r) * k;
        },
        world: (x, y, z = 0) => new Vector3(x, y, z).applyMatrix4(f.F),
        scale: 12 * s + new Vector3().setFromMatrixPosition(f.F).length(),
    };
}

/** Stretch the circle: move its vertex and carry its curve. */
function stretchCircle(sc: Scene): HalfEdge {
    sc.rim.position.applyMatrix4(sc.M);
    const report = carryGeometryWithVertices(sc.mesh, new Set([sc.rim.id]), sc.M);
    expect(report).toEqual({ curves: 1, surfaces: 0, stretched: 0 });
    return sc.disc.outerLoop!;
}

function triangleArea(pos: number[]): number {
    let a = 0;
    for (let i = 0; i + 8 < pos.length; i += 9) {
        const p = new Vector3(pos[i], pos[i + 1], pos[i + 2]);
        const q = new Vector3(pos[i + 3], pos[i + 4], pos[i + 5]);
        const w = new Vector3(pos[i + 6], pos[i + 7], pos[i + 8]);
        a += new Vector3().crossVectors(q.sub(p), w.sub(p)).length() / 2;
    }
    return a;
}

describe('ADR-107 slice 1 — the ellipse edge in the kernel', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            it('an uneven scale of an imprinted circle makes it an ellipse edge on its true curve; the solid stays valid', () => {
                const sc = scene(f);
                const rim = stretchCircle(sc);
                expect(rim.curve.type).toBe('ellipse');
                expect(rim.twin!.curve).toBe(rim.curve);
                expect(validateMesh(sc.mesh, '+1', { expectClosed: true })).toEqual([]);
                // The drawn edge and uniform samples lie on the ellipse.
                for (const p of tessellateHalfEdge(rim)) expect(sc.residual(p)).toBeLessThan(1e-9 * sc.scale);
                for (const p of sampleHalfEdgeUniform(rim, 17)) expect(sc.residual(p)).toBeLessThan(1e-9 * sc.scale);
                // Both halves walk it in opposite senses, start and end on the vertex.
                const a = sampleHalfEdgeAtParameters(rim, [0.25])[0];
                const b = sampleHalfEdgeAtParameters(rim.twin!, [0.75])[0];
                expect(a.distanceTo(b)).toBeLessThan(1e-9 * sc.scale);
            });

            it('areas: the disc is π·r·(k·r), the top less it; the composed and render soups agree; the volume is the box', () => {
                const sc = scene(f);
                stretchCircle(sc);
                const area = Math.PI * sc.r * sc.r * K;
                const top = 12 * 8 * f.s * f.s;
                expect(computeFaceSurfaceArea(sc.mesh, sc.disc)).toBeCloseTo(area, 6 - Math.log10(f.s * f.s));
                expect(computeFaceSurfaceArea(sc.mesh, sc.top)).toBeCloseTo(top - area, 6 - Math.log10(f.s * f.s));
                // The viewport fill: within the chord sagitta budget times the perimeter.
                const fill = faceFillTriangles(sc.mesh, sc.disc)!;
                const perim = ellipseLength(sc.disc.outerLoop!.curve as EllipseCurve);
                expect(Math.abs(triangleArea(fill) - area)).toBeLessThan(deviationOf(sc.disc.outerLoop!) * perim);
                // The compose soup is closed, and its volume the box's.
                const soup = halfEdgeToMeshGL(sc.mesh, 0);
                const counts = new Map<string, number>();
                for (let i = 0; i < soup.triVerts.length; i += 3) {
                    for (let j = 0; j < 3; j++) {
                        const a = soup.triVerts[i + j], b = soup.triVerts[i + ((j + 1) % 3)];
                        counts.set(`${a},${b}`, (counts.get(`${a},${b}`) ?? 0) + 1);
                    }
                }
                for (const key of counts.keys()) {
                    const [a, b] = key.split(',');
                    expect(counts.get(`${b},${a}`)).toBe(counts.get(key));
                }
                expect(computeSignedVolume(sc.mesh)).toBeCloseTo(12 * 8 * 2 * f.s ** 3, 3 - Math.log10(f.s ** 3));
            });

            it('length, bounds, and the Inspector-facing reads are the ellipse\'s', () => {
                const sc = scene(f);
                const rim = stretchCircle(sc);
                const e = rim.curve as EllipseCurve;
                // Ramanujan's second approximation, an independent closed form (≲ 1e-6 relative here).
                const a = sc.r * K, b = sc.r;
                const h = ((a - b) / (a + b)) ** 2;
                const ram = Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
                expect(Math.abs(halfEdgeCurveLength(rim) - ram) / ram).toBeLessThan(1e-6);
                expect(halfEdgeCurveLength(rim)).toBe(ellipseLength(e));
            });

            it('picking and point-in-face read the ellipse, not the old circle and not a chord', () => {
                const sc = scene(f);
                stretchCircle(sc);
                const dir = new Vector3(Math.cos(f.phi), Math.sin(f.phi), 0);
                const across = new Vector3(-dir.y, dir.x, 0);
                const up = new Vector3(0, 0, 1).transformDirection(f.F);
                // Inside the ellipse, outside the old circle: 1.5r along the stretch.
                const inside = sc.world(dir.x * 1.5 * sc.r, dir.y * 1.5 * sc.r);
                // Outside the ellipse, inside its bounding circle of radius k·r: 1.2r across it.
                const outside = sc.world(across.x * 1.2 * sc.r, across.y * 1.2 * sc.r);
                expect(sc.residual(inside)).toBeGreaterThan(0);
                expect(sc.mesh.pointInFaceTrimmed(inside, sc.disc)).toBe(true);
                expect(sc.mesh.pointInFaceTrimmed(inside, sc.top)).toBe(false);
                expect(sc.mesh.pointInFaceTrimmed(outside, sc.disc)).toBe(false);
                expect(sc.mesh.pointInFaceTrimmed(outside, sc.top)).toBe(true);
                const hit = new Vector3();
                const ray = (p: Vector3) => new Ray(p.clone().addScaledVector(up, 5 * f.s), up.clone().negate());
                expect(raycastFace(sc.disc, sc.mesh.getFaceVertices(sc.disc), ray(inside), hit)).toBe(true);
                expect(hit.distanceTo(inside)).toBeLessThan(1e-9 * sc.scale);
                expect(raycastFace(sc.disc, sc.mesh.getFaceVertices(sc.disc), ray(outside), hit)).toBe(false);
            });

            it('the spatial index holds the edge along the ellipse after its shape is re-indexed', () => {
                const sc = scene(f);
                const rim = stretchCircle(sc);
                sc.mesh.syncCurvedEdgeIndex();
                // The far end of the major axis: k·r from the center, far off any chord of the old circle.
                const dir = new Vector3(Math.cos(f.phi), Math.sin(f.phi), 0);
                const tip = sc.world(dir.x * K * sc.r, dir.y * K * sc.r);
                const ids = sc.mesh.spatialIndex.query(tip, 0.05 * f.s).map((it) => it.id);
                expect(ids.includes(rim.id) || ids.includes(rim.twin!.id)).toBe(true);
            });

            it('save, load, save is byte-identical; the JSON is the seven fields of ADR-107 D1', () => {
                const sc = scene(f);
                stretchCircle(sc);
                const once = JSON.stringify(sc.mesh.toJSON());
                const copy = new HalfEdgeMesh();
                copy.fromJSON(JSON.parse(once));
                expect(JSON.stringify(copy.toJSON())).toBe(once);
                const he = JSON.parse(once).halfEdges.find((h: { curve?: { type: string } }) => h.curve?.type === 'ellipse');
                expect(Object.keys(he.curve).sort()).toEqual(['axisU', 'axisV', 'center', 'startAngle', 'sweepAngle', 'type']);
                expect(validateMesh(copy, '+1', { expectClosed: true })).toEqual([]);
            });

            it('a scale back returns the arc (ADR-107 D5) and the circle\'s area', () => {
                const sc = scene(f);
                stretchCircle(sc);
                const back = sc.M.clone().invert();
                sc.rim.position.applyMatrix4(back);
                carryGeometryWithVertices(sc.mesh, new Set([sc.rim.id]), back);
                const curve = sc.disc.outerLoop!.curve as ArcCurve;
                expect(curve.type).toBe('arc');
                expect(curve.radius).toBeCloseTo(sc.r, 12);
                expect(computeFaceSurfaceArea(sc.mesh, sc.disc)).toBeCloseTo(Math.PI * sc.r * sc.r, 6 - Math.log10(f.s * f.s));
                expect(validateMesh(sc.mesh, '+1', { expectClosed: true })).toEqual([]);
            });

            it('a line across the disc splits the ellipse at its true crossings, and divides the disc', () => {
                const sc = scene(f);
                stretchCircle(sc);
                const across = new Vector3(-Math.sin(f.phi), Math.cos(f.phi), 0);
                const a = sc.world(-across.x * 3 * sc.r, -across.y * 3 * sc.r);
                const b = sc.world(across.x * 3 * sc.r, across.y * 3 * sc.r);
                const hits = sc.mesh.splitEdgesBySegment(a, b);
                const onEllipse = hits.filter((v) => sc.residual(v.position) < 1e-9 * sc.scale);
                expect(onEllipse.length).toBe(2);
                // The crossings are where the line meets x²/(kr)² + y²/r² = 1 in the stretch frame: ±r across.
                for (const v of onEllipse) {
                    expect(v.position.clone().applyMatrix4(sc.toCircle).length()).toBeCloseTo(sc.r, 9);
                }
                // Every piece of the old edge is still an ellipse on the same curve.
                for (const he of sc.mesh.halfEdges.values()) {
                    if (he.curve.type !== 'ellipse') continue;
                    for (const p of tessellateHalfEdge(he)) expect(sc.residual(p)).toBeLessThan(1e-9 * sc.scale);
                }
                expect(validateMesh(sc.mesh, '+1', { expectClosed: true })).toEqual([]);
                sc.mesh.makeFaceEdge(onEllipse[0], onEllipse[1]);
                const discs = [...sc.mesh.faces.values()].filter((face) =>
                    sc.mesh.getFaceHalfEdges(face).some((he) => he.curve.type === 'ellipse') && face.id !== sc.top.id);
                expect(discs.length).toBe(2);
                const areaEach = (Math.PI * sc.r * sc.r * K) / 2;
                for (const d of discs) {
                    expect(computeFaceSurfaceArea(sc.mesh, d)).toBeCloseTo(areaEach, 5 - Math.log10(f.s * f.s));
                }
                expect(validateMesh(sc.mesh, '+1', { expectClosed: true })).toEqual([]);
            });

            it('crossings with a line (K1, closed form) and with a face (K2) land on the ellipse', () => {
                const sc = scene(f);
                const rim = stretchCircle(sc);
                const e = rim.curve as EllipseCurve;
                const dir = new Vector3(Math.cos(f.phi), Math.sin(f.phi), 0);
                const p = sc.world(-dir.x * 3 * sc.r, -dir.y * 3 * sc.r);
                const q = sc.world(dir.x * 3 * sc.r, dir.y * 3 * sc.r);
                const res = intersectCurves(
                    { curve: { type: 'line' }, start: p, end: q },
                    { curve: e, start: rim.twin!.vertex.position, end: rim.vertex.position },
                );
                expect(res.kind).toBe('ok');
                if (res.kind !== 'ok') return;
                expect(res.crossings.length).toBe(2);
                for (const c of res.crossings) {
                    expect(sc.residual(c.point)).toBeLessThan(1e-9 * sc.scale);
                    expect(pointOnEllipse(e, c.tB).distanceTo(c.point)).toBeLessThan(1e-9 * sc.scale);
                }
                // The ellipse against the box's side face at x = 6s: a vertical plane it does not reach.
                const side = [...sc.mesh.faces.values()].find((face) =>
                    sc.mesh.getFaceVertices(face).every((v) => Math.abs(v.position.clone().applyMatrix4(f.F.clone().invert()).x - 6 * f.s) < 1e-6 * sc.scale))!;
                const miss = intersectCurveFace(e, side);
                expect(miss.kind).toBe('intersection');
                if (miss.kind === 'intersection') expect(miss.points.length).toBe(0);
                // A plane through the center square to the top: two pierces, both on the ellipse.
                const cut = new HalfEdgeMesh();
                const corners = [[-30, 0, -9], [30, 0, -9], [30, 0, 9], [-30, 0, 9]].map(([x, y, z]) =>
                    cut.addVertex(sc.world(x * f.s, y * f.s, z * f.s)));
                for (let i = 0; i < 4; i++) cut.makeFaceEdge(corners[i], corners[(i + 1) % 4]);
                const quad = [...cut.faces.values()][0];
                const pierce = intersectCurveFace(e, quad);
                expect(pierce.kind).toBe('intersection');
                if (pierce.kind === 'intersection') {
                    expect(pierce.points.length).toBe(2);
                    for (const pt of pierce.points) expect(sc.residual(pt.point)).toBeLessThan(1e-9 * sc.scale);
                }
            });

            it('Offset raises or recesses the elliptical disc (ADR-107 slice 2); Offset Faces still refuses, mesh untouched', () => {
                const sc = scene(f);
                stretchCircle(sc);
                const plan = planOffset(sc.mesh, sc.disc, 0.5 * f.s);
                expect(plan.kind).toBe('sub-region-bump');
                const before = JSON.stringify(sc.mesh.toJSON());
                expect(() => offsetWall(sc.mesh, [sc.disc], 0.2 * f.s)).toThrow(/elliptical edge/);
                expect(JSON.stringify(sc.mesh.toJSON())).toBe(before);
            });

            it('a copy and a bake carry the ellipse', () => {
                const sc = scene(f);
                stretchCircle(sc);
                const map = sc.mesh.duplicateEntitiesMapped(new Set([sc.rim.id])).vertices;
                const copyRim = sc.mesh.vertices.get(map.get(sc.rim.id)!)!;
                const copyEdge = [...sc.mesh.halfEdges.values()].find((he) => he.vertex === copyRim && he.twin?.vertex === copyRim)!;
                expect(copyEdge.curve.type).toBe('ellipse');
                expect(copyEdge.curve).not.toBe(sc.disc.outerLoop!.curve);
                for (const p of tessellateHalfEdge(copyEdge)) expect(sc.residual(p)).toBeLessThan(1e-9 * sc.scale);
                // Bake a rigid move: every point moves with it.
                const move = new Matrix4().makeRotationZ(0.4).setPosition(3, -2, 1);
                const want = tessellateHalfEdge(sc.disc.outerLoop!).map((p) => p.applyMatrix4(move));
                bakeRigidTransform(sc.mesh, move);
                const disc = [...sc.mesh.faces.values()].find((face) => face.id === sc.disc.id)!;
                const got = tessellateHalfEdge(disc.outerLoop!);
                expect(got.length).toBe(want.length);
                for (let i = 0; i < got.length; i++) expect(got[i].distanceTo(want[i])).toBeLessThan(1e-9 * sc.scale);
            });

            it('the reconciler: an end slid along the ellipse keeps the curve; one moved off it keeps the angle', () => {
                const sc = scene(f);
                stretchCircle(sc);
                // Two crossings make the ellipse a digon of two open arcs.
                const across = new Vector3(-Math.sin(f.phi), Math.cos(f.phi), 0);
                const vs = sc.mesh.splitEdgesBySegment(
                    sc.world(-across.x * 3 * sc.r, -across.y * 3 * sc.r), sc.world(across.x * 3 * sc.r, across.y * 3 * sc.r),
                ).filter((v) => sc.residual(v.position) < 1e-9 * sc.scale);
                const before = consistentArcs(sc.mesh);
                const ellBefore = [...sc.mesh.halfEdges.values()].find((h) => h.curve.type === 'ellipse')!.curve as EllipseCurve;
                const U0 = ellBefore.axisU.clone();
                // Slide one vertex along the curve (to the old circle's θ = 2.0 image).
                const slid = new Vector3(sc.r * Math.cos(2.0), sc.r * Math.sin(2.0), 0).applyMatrix4(stretchLocal(f.phi, K)).applyMatrix4(f.F);
                vs[0].position.copy(slid);
                const ev = reconcileArcs(sc.mesh, before, { notify: false });
                expect(ev.length).toBe(2);
                expect(ev.every((x) => x.kind === 'ellipse' && x.action === 'refit')).toBe(true);
                for (const he of sc.mesh.halfEdges.values()) {
                    if (he.curve.type !== 'ellipse') continue;
                    expect((he.curve as EllipseCurve).axisU.distanceTo(U0)).toBeLessThan(1e-12 * sc.scale);
                    for (const p of tessellateHalfEdge(he)) expect(sc.residual(p)).toBeLessThan(1e-9 * sc.scale);
                }
                expect(checkEllipseEdges(sc.mesh)).toEqual([]);
                // Off the curve: each arc is the image of itself under a similarity; ends on vertices.
                const base = consistentArcs(sc.mesh);
                vs[0].position.addScaledVector(new Vector3(0, 0, 1).transformDirection(f.F).cross(new Vector3(1, 0, 0)).normalize(), 0.3 * sc.r);
                reconcileArcs(sc.mesh, base, { notify: false });
                expect(checkEllipseEdges(sc.mesh)).toEqual([]);
            });
        });
    }

    it('a load is verbatim; an old (arc-only) document loads as it was written; an unknown kind refuses the load', () => {
        const mesh = new HalfEdgeMesh();
        mesh.makeCircleEdge(new Vector3(1, 2, 3), 4, new Vector3(0.31, -0.52, 0.79).normalize());
        const old = JSON.stringify(mesh.toJSON());
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(old));
        expect(JSON.stringify(loaded.toJSON())).toBe(old);
        // A round ellipse a foreign writer stored stays an ellipse until something writes it.
        const json: EdgeCurveJSON = {
            type: 'ellipse', center: [0, 0, 0], axisU: [2, 0, 0], axisV: [0, 2, 0], startAngle: 0, sweepAngle: 1,
        };
        expect(edgeCurveFromJSON(json).type).toBe('ellipse');
        expect(() => edgeCurveFromJSON({ type: 'hyperbola' } as unknown as EdgeCurveJSON)).toThrow(/unknown edge curve type/);
    });

    it('validator rule 26 reports a collapsed ellipse, a sweep that disagrees with the edge, and ends off the vertices', () => {
        const fresh = () => {
            const sc = scene(FRAMES[1]);
            const rim = stretchCircle(sc);
            return { sc, e: rim.curve as EllipseCurve };
        };
        let { sc, e } = fresh();
        expect(checkEllipseEdges(sc.mesh)).toEqual([]);
        rewriteCurveRecord(sc.mesh, e, (x) => x.axisV.copy(x.axisU).multiplyScalar(2));
        expect(checkEllipseEdges(sc.mesh).join()).toMatch(/collapsed/);
        ({ sc, e } = fresh());
        rewriteCurveRecord(sc.mesh, e, (x) => { x.sweepAngle = Math.PI; });
        expect(checkEllipseEdges(sc.mesh).join()).toMatch(/self-loop exactly when/);
        ({ sc, e } = fresh());
        rewriteCurveRecord(sc.mesh, e, (x) => { x.center.x += 0.01; });
        expect(checkEllipseEdges(sc.mesh).join()).toMatch(/ends are not at its vertices/);
        ({ sc, e } = fresh());
        rewriteCurveRecord(sc.mesh, e, (x) => { x.startAngle = Number.NaN; });
        expect(checkEllipseEdges(sc.mesh).join()).toMatch(/non-finite/);
        expect(validateMesh(sc.mesh).join()).toMatch(/non-finite/);
    });

    it('a wire arc stretched is an open ellipse arc; a stretch that flattens its plane is refused', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(5, 0, 0));
        const b = mesh.addVertex(new Vector3(0, 5, 0));
        const arc = normalizeArcBasis({
            type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: 5,
            startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(1, 0, 0),
        });
        const he = mesh.makeArcEdge(a, b, arc);
        const m = new Matrix4().makeScale(3, 1, 1);
        a.position.applyMatrix4(m);
        b.position.applyMatrix4(m);
        expect(carryGeometryWithVertices(mesh, new Set([a.id, b.id]), m).stretched).toBe(0);
        const e = he.curve as EllipseCurve;
        expect(e.type).toBe('ellipse');
        for (const t of [0, 0.5, 1]) {
            const p = pointOnEllipse(e, t);
            expect((p.x / 15) ** 2 + (p.y / 5) ** 2).toBeCloseTo(1, 12);
        }
        expect(checkEllipseEdges(mesh)).toEqual([]);
        const flat = new Matrix4().makeScale(1, 0, 1);
        const before = JSON.stringify(mesh.toJSON());
        expect(carryGeometryWithVertices(mesh, new Set([a.id, b.id]), flat).stretched).toBe(1);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
