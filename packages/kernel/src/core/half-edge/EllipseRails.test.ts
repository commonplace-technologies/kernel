/**
 * ADR-107 slice 2 — ellipses as RAILS of curved faces.
 *
 * Every fixture is a right circular cylinder (or frustum) raised from a
 * circle by the kernel, then carried through an affine map `M` that is
 * uneven in the plane of its rims (D4): an elliptic cylinder. Ground truth
 * never comes from the code under test: a point `q` is on the image wall
 * exactly when `M⁻¹·q`, read in the source cylinder's own frame, is at
 * radius `R` from its axis (`R(z)` on a frustum, `R(z)` of the hyperboloid
 * on a twisted wall). Volumes are `|det M|` times the source's closed form;
 * the lateral area is an independent quadrature of `|S_θ × S_z|` over the
 * image of the source's own `(θ, z)` parameterization.
 *
 * Three frames: axis-aligned at the origin (a stretch along x); tilted, off
 * the origin, under a SKEW map (an in-plane stretch with shear, and the axis
 * sheared too, so the image is an oblique elliptic cylinder); building
 * scale, tilted, off the origin (a shrink at 69° to the rim vertex).
 */
import { beforeAll, describe, it, expect } from 'vitest';
import { tagWindowPanesAsHostPatch } from './WindowPaneHostPatch';
import { Matrix3, Matrix4, Ray, Vector3 } from '../math/linear';

import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { EllipseCurve } from './EdgeCurve';
import { edgeCurveFromJSON, edgeCurveToJSON } from './EdgeCurve';
import { hasRails } from './FaceSurface';
import { carryGeometryWithVertices, carryWouldStretch } from './CarryTransform';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from './MeshValidator';
import { computeFaceSurfaceArea } from './FaceArea';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { normalAt, raycastFace, resolveRailBFlip, tessellateRuledFace } from './RuledSurface';
import { projectPointToRuledUV } from './PointLocation';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { planOffset } from './OffsetPlan';
import { offsetWall } from './OffsetWall';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { extrudeFaceSubRegionBump } from './SubRegionExtrude';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { meshIntersection } from '../bsp/MeshBoolean';
import type { TrimmedRailRefitReport } from '../bsp/TrimmedRailRefit';
import { railPairPoint } from '../math/RailPairSurface';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { railHostOf } from './RailHostView';
import { relocateClosedBandSeam } from './ClosedBandSeamRelocation';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { ellipseNormal } from '../math/EllipseMath';
import { RENDER_DEVIATION_REL } from '../math/tolerances/halfEdge';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

/** The render deviation the soups are cut at: volumes are inscribed within a few of it over the radius. */
const DEV = 0.005;
/** Four float32 ulps, relative: the compose soup's positions are float32. */
const F32 = 4 * 2 ** -23;

interface Frame {
    name: string;
    center: Vector3;
    axis: Vector3;
    R: number;
    H: number;
    /** The map in the cylinder's own frame (x, y in the rims' plane, z up the axis). */
    local: Matrix3;
}

const FRAMES: Frame[] = [
    {
        name: 'axis-aligned, at the origin',
        center: new Vector3(), axis: new Vector3(0, 0, 1), R: 5, H: 8,
        local: new Matrix3().set(1.8, 0, 0, 0, 1, 0, 0, 0, 1),
    },
    {
        name: 'tilted, off-origin, a skew map (oblique image)',
        center: new Vector3(13.7, -4.2, 6.9), axis: new Vector3(0.31, -0.52, 0.79).normalize(), R: 3, H: 5,
        local: new Matrix3().set(1.6, 0.45, 0.3, 0, 0.8, 0, 0, 0, 1),
    },
    {
        name: 'building scale, tilted, off-origin',
        center: new Vector3(250, -130, 12), axis: new Vector3(-0.4, 0.3, 0.86).normalize(), R: 40, H: 60,
        local: (() => {
            const phi = 1.2, k = 0.55;
            const d = [Math.cos(phi), Math.sin(phi)];
            return new Matrix3().set(
                1 + (k - 1) * d[0] * d[0], (k - 1) * d[0] * d[1], 0,
                (k - 1) * d[1] * d[0], 1 + (k - 1) * d[1] * d[1], 0,
                0, 0, 1,
            );
        })(),
    },
];

/** The cylinder's own frame: x toward the rim vertex `makeCircleEdge` places, z up the axis. */
function frameMatrix(f: Frame, mesh: HalfEdgeMesh): Matrix4 {
    const z = f.axis.clone().normalize();
    const rim = [...mesh.vertices.values()].find((v) => v.position.clone().sub(f.center).dot(z) < 1e-9 * f.R)!;
    const x = rim.position.clone().sub(f.center);
    x.addScaledVector(z, -x.dot(z)).normalize();
    const y = new Vector3().crossVectors(z, x);
    return new Matrix4().makeBasis(x, y, z).setPosition(f.center);
}

interface Elliptic {
    mesh: HalfEdgeMesh;
    wall: Face;
    /** World map applied to the source. */
    M: Matrix4;
    /** World → the source cylinder's own frame. */
    toSource: Matrix4;
    /** |det M|. */
    det: number;
    scale: number;
}

function mapOf(f: Frame, mesh: HalfEdgeMesh): { M: Matrix4; toSource: Matrix4; det: number } {
    const F = frameMatrix(f, mesh);
    const L = new Matrix4().setFromMatrix3(f.local);
    const M = F.clone().multiply(L).multiply(F.clone().invert());
    return { M, toSource: F.clone().multiply(L).invert(), det: Math.abs(f.local.determinant()) };
}

/** Carry every vertex of `mesh` (and so every curve) through `M`. */
function carryAll(mesh: HalfEdgeMesh, M: Matrix4) {
    const ids = new Set([...mesh.vertices.keys()]);
    for (const v of mesh.vertices.values()) v.position.applyMatrix4(M);
    return carryGeometryWithVertices(mesh, ids, M);
}

function elliptic(f: Frame, taper = 1): Elliptic {
    const { mesh, wall } = buildMonogonSolid({ center: f.center, axis: f.axis, radius: f.R, height: f.H, scale: taper });
    const { M, toSource, det } = mapOf(f, mesh);
    const report = carryAll(mesh, M);
    expect(report).toEqual({ curves: 2, surfaces: 0, stretched: 0 });
    return { mesh, wall, M, toSource, det, scale: Math.max(f.R, f.H) + f.center.length() };
}

/** Distance of a world point from the image wall, in the source (× the map's largest stretch, for world units). */
function offWall(e: Elliptic, f: Frame, q: Vector3, taper = 1): number {
    const p = q.clone().applyMatrix4(e.toSource);
    const r = f.R * (1 + (taper - 1) * (p.z / f.H));
    return Math.abs(Math.hypot(p.x, p.y) - r);
}

/** The outward normal of the image wall at `q`, from the source's: `M^{-T}·n`. */
function analyticNormal(e: Elliptic, q: Vector3): Vector3 {
    const p = q.clone().applyMatrix4(e.toSource);
    const nSrc = new Vector3(p.x, p.y, 0).normalize();
    const lin = new Matrix3().setFromMatrix4(e.toSource);
    // n_world ∝ (toSource)^T · n_source.
    return nSrc.applyMatrix3(lin.transpose()).normalize();
}

/** `∫∫ |S_θ × S_z|` of the image of the source wall, by Simpson in θ (the integrand does not depend on z). */
function lateralArea(f: Frame, e: Elliptic): number {
    const lin = new Matrix3().setFromMatrix4(e.M);
    const F = frameMatrix(f, e.mesh);
    const Flin = new Matrix3().setFromMatrix4(F);
    const sz = new Vector3(0, 0, f.H).applyMatrix3(Flin).applyMatrix3(lin);
    const N = 20000;
    let sum = 0;
    for (let i = 0; i <= N; i++) {
        const th = (2 * Math.PI * i) / N;
        const st = new Vector3(-f.R * Math.sin(th), f.R * Math.cos(th), 0).applyMatrix3(Flin).applyMatrix3(lin);
        const w = i === 0 || i === N ? 1 : i % 2 === 1 ? 4 : 2;
        sum += w * new Vector3().crossVectors(st, sz).length();
    }
    return (sum * (2 * Math.PI / N)) / 3;
}

function railsOf(face: Face): [HalfEdge, HalfEdge] {
    if (!hasRails(face.surface)) throw new Error('no rails');
    return [face.surface.railA, face.surface.railB];
}

/** Directed edges of a triangle soup (positions keyed exactly) with no reverse partner. */
function openEdges(tris: Vector3[][]): number {
    const key = (p: Vector3) => `${p.x},${p.y},${p.z}`;
    const count = new Map<string, number>();
    for (const t of tris) {
        for (let k = 0; k < 3; k++) {
            const e = `${key(t[k])}|${key(t[(k + 1) % 3])}`;
            count.set(e, (count.get(e) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const [e, n] of count) {
        const [a, b] = e.split('|');
        if (n !== 1 || count.get(`${b}|${a}`) !== 1) open++;
    }
    return open;
}

function soupTriangles(mesh: HalfEdgeMesh): Vector3[][] {
    const gl = halfEdgeToMeshGL(mesh, 0);
    const at = (i: number) => new Vector3(gl.vertProperties[i * 3], gl.vertProperties[i * 3 + 1], gl.vertProperties[i * 3 + 2]);
    const out: Vector3[][] = [];
    for (let t = 0; t + 2 < gl.triVerts.length; t += 3) out.push([at(gl.triVerts[t]), at(gl.triVerts[t + 1]), at(gl.triVerts[t + 2])]);
    return out;
}

beforeAll(async () => {
    // The re-fit and the rail views ride in the lazy developed-arc chunk.
    await loadDevelopedArcEvaluator();
}, 60_000);

describe('ADR-107 slice 2 — an elliptic cylinder is a cylinder carried through an uneven map', { timeout: 60_000 }, () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            it('the carry stretches both rims into ellipse rails; the wall stays one ruled face; the solid is valid', () => {
                const e = elliptic(f);
                const [a, b] = railsOf(e.wall);
                expect(e.wall.surface.kind).toBe('ruled');
                expect([a.curve.type, b.curve.type]).toEqual(['ellipse', 'ellipse']);
                expect(e.mesh.faces.size).toBe(3);
                expect(e.mesh.vertices.size).toBe(2);
                expect(validateMesh(e.mesh, '+1', { expectClosed: true })).toEqual([]);
                const ep = computeEulerPoincareCounts(e.mesh);
                expect([ep.C, ep.G]).toEqual([1, 0]);
                // Every rail sample lies on the image wall, at its rim.
                const ts = [0, 0.13, 0.37, 0.5, 0.71, 0.94, 1];
                for (const rail of [a, b]) {
                    for (const p of sampleHalfEdgeAtParameters(rail, ts)) expect(offWall(e, f, p)).toBeLessThan(1e-9 * e.scale);
                }
            });

            it('the wall: the inverse lands on it, the normal is the image normal, the strip is on it', () => {
                const e = elliptic(f);
                const F = frameMatrix(f, e.mesh);
                for (const [th, z] of [[0.3, 0.2], [1.9, 0.5], [3.4, 0.85], [5.6, 0.05]]) {
                    const q = new Vector3(f.R * Math.cos(th), f.R * Math.sin(th), z * f.H).applyMatrix4(F).applyMatrix4(e.M);
                    const uv = projectPointToRuledUV(q, e.wall)!;
                    expect(Math.sqrt(uv.distSq)).toBeLessThan(1e-9 * e.scale);
                    const n = normalAt(e.mesh, e.wall, uv.u, uv.v);
                    expect(n.dot(analyticNormal(e, q))).toBeGreaterThan(0);
                    // (u, v) is the inverse's, good to ~1e-10.
                    expect(n.clone().cross(analyticNormal(e, q)).length()).toBeLessThan(1e-8);
                }
                // At the kernel's own (u, v) grid, the half-turn included
                // (where an axis reference taken off the rails' midpoints
                // sits on the wall itself): outward, and exact.
                const [ra, rb] = railsOf(e.wall);
                const flip = resolveRailBFlip(ra, rb);
                for (const u of [0.1, 0.25, 0.5, 0.75, 0.9]) {
                    for (const v of [0.2, 0.5, 0.8]) {
                        const pa = sampleHalfEdgeAtParameters(ra, [u])[0];
                        const pb = sampleHalfEdgeAtParameters(rb, [flip ? 1 - u : u])[0];
                        const q = pa.multiplyScalar(1 - v).addScaledVector(pb, v);
                        expect(offWall(e, f, q)).toBeLessThan(1e-9 * e.scale);
                        const n = normalAt(e.mesh, e.wall, u, v);
                        const want = analyticNormal(e, q);
                        expect(n.dot(want)).toBeGreaterThan(0);
                        expect(n.clone().cross(want).length()).toBeLessThan(1e-11);
                    }
                }
                const strip = tessellateRuledFace(e.wall)!;
                for (let i = 0; i < strip.positions.length; i += 3) {
                    const p = new Vector3(strip.positions[i], strip.positions[i + 1], strip.positions[i + 2]);
                    expect(offWall(e, f, p)).toBeLessThan(1e-9 * e.scale);
                }
            });

            it('volume |det|·πR²H, lateral area by quadrature, caps |det|·πR²', () => {
                const e = elliptic(f);
                const want = e.det * Math.PI * f.R * f.R * f.H;
                const got = computeSignedVolume(e.mesh);
                // The soup is inscribed in the wall: below the volume, by at most its chords.
                expect(got).toBeLessThanOrEqual(want * (1 + 1e-9));
                expect(got).toBeGreaterThan(want * (1 - 4 * DEV / Math.min(f.R, 5)));
                expect(computeFaceSurfaceArea(e.mesh, e.wall) / lateralArea(f, e)).toBeCloseTo(1, 6);
                const capArea = Math.PI * f.R * f.R
                    * new Vector3().crossVectors(
                        new Vector3(1, 0, 0).applyMatrix3(f.local), new Vector3(0, 1, 0).applyMatrix3(f.local)).length();
                for (const cap of [...e.mesh.faces.values()].filter((x) => x !== e.wall)) {
                    expect(computeFaceSurfaceArea(e.mesh, cap) / capArea).toBeCloseTo(1, 6);
                }
            });

            it('the compose soup is watertight and every vertex is on the solid\'s boundary', () => {
                const e = elliptic(f);
                const tris = soupTriangles(e.mesh);
                expect(openEdges(tris)).toBe(0);
                let worst = 0;
                for (const t of tris) {
                    for (const p of t) {
                        const s = p.clone().applyMatrix4(e.toSource);
                        const onCap = Math.abs(s.z) < 1e-9 * e.scale || Math.abs(s.z - f.H) < 1e-9 * e.scale;
                        if (!onCap) worst = Math.max(worst, offWall(e, f, p));
                    }
                }
                // Every vertex off the caps is a sample of the wall (the
                // soup's positions are float32: a few ulps of the coordinates).
                expect(worst).toBeLessThan(F32 * e.scale);
            });

            it('the BSP gateway: every wall polygon on its own plane, facing out; the soup is watertight', () => {
                const e = elliptic(f);
                const polys = tessellateMeshForBsp(e.mesh, 'a');
                expect(openEdges(polys.map((p) => [...p.vertices]))).toBe(0);
                let wallPolys = 0;
                for (const p of polys) {
                    const [p0, p1, p2] = p.vertices;
                    const own = new Vector3().crossVectors(p1.clone().sub(p0), p2.clone().sub(p0)).normalize();
                    expect(own.dot(p.normal)).toBeGreaterThan(1 - 1e-9);
                    if (p.sourceFace?.faceId !== e.wall.id) continue;
                    wallPolys++;
                    const c = p0.clone().add(p1).add(p2).divideScalar(3);
                    expect(p.normal.dot(analyticNormal(e, c))).toBeGreaterThan(0.9);
                }
                expect(wallPolys).toBeGreaterThan(0);
            });

            it('a Boolean: the slab between two section planes is |det|·πR²·H/2', async () => {
                const e = elliptic(f);
                const F = frameMatrix(f, e.mesh);
                const slab = new HalfEdgeMesh();
                addCuboidShell(slab, {
                    min: new Vector3(-3 * f.R, -3 * f.R, f.H / 4), max: new Vector3(3 * f.R, 3 * f.R, (3 * f.H) / 4),
                });
                // The slab is placed by the same map: its faces stay the image of the source's section planes.
                bakeRigidTransform(slab, F);
                for (const v of slab.vertices.values()) v.position.applyMatrix4(e.M);
                const want = (e.det * Math.PI * f.R * f.R * f.H) / 2;
                const result = meshIntersection(e.mesh, slab);
                expect(result.ok).toBe(true);
                if (!result.ok) return;
                expect(validateMesh(result.mesh, '+1', { expectClosed: true })).toEqual([]);
                const got = computeSignedVolume(result.mesh);
                expect(got).toBeLessThanOrEqual(want * (1 + 1e-6));
                expect(got).toBeGreaterThan(want * (1 - 3e-3));
                // Under the re-fit the wall comes back as ONE face on its
                // surface, its by-value rails ellipses (the sections between
                // the rails stay chords until slice 3).
                const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
                const refit = meshIntersection(e.mesh, slab, { refitCurvedFaces: true, refitReport: report });
                expect(refit.ok).toBe(true);
                if (!refit.ok) return;
                expect(report.stillFacetedCount).toBe(0);
                expect(validateMesh(refit.mesh, '+1', { expectClosed: true })).toEqual([]);
                const walls = [...refit.mesh.faces.values()].filter((x) => x.surface.kind === 'trimmed-rail');
                expect(walls.length).toBe(1);
                const w = walls[0].surface;
                if (w.kind !== 'trimmed-rail') throw new Error('kind');
                expect([w.rails.railA.type, w.rails.railB.type]).toEqual(['ellipse', 'ellipse']);
                for (const u of [0, 0.3, 0.7]) {
                    for (const v of [0, 0.5, 1]) expect(offWall(e, f, railPairPoint(w.rails, u, v))).toBeLessThan(1e-9 * e.scale);
                }
                const refitVolume = computeSignedVolume(refit.mesh);
                expect(refitVolume).toBeLessThanOrEqual(want * (1 + 1e-6));
                expect(refitVolume).toBeGreaterThan(want * (1 - 3e-3));
            });

            it('a ray at the wall picks it on the ellipse', () => {
                const e = elliptic(f);
                const F = frameMatrix(f, e.mesh);
                const q = new Vector3(f.R * Math.cos(2.2), f.R * Math.sin(2.2), 0.6 * f.H).applyMatrix4(F).applyMatrix4(e.M);
                const n = analyticNormal(e, q);
                const ray = new Ray(q.clone().addScaledVector(n, 10 * f.R), n.clone().negate());
                const hit = new Vector3();
                expect(raycastFace(e.wall, e.mesh.getFaceVertices(e.wall), ray, hit)).toBe(true);
                // The strip the pick reads is inscribed: within the render chord of the wall.
                expect(offWall(e, f, hit)).toBeLessThan(0.01 * f.R);
                expect(hit.distanceTo(q)).toBeLessThan(0.01 * f.R);
            });

            it('save, load, save is byte-identical; the loaded solid is the same', () => {
                const e = elliptic(f);
                const json = JSON.stringify(e.mesh.toJSON());
                const back = new HalfEdgeMesh();
                back.fromJSON(JSON.parse(json));
                expect(JSON.stringify(back.toJSON())).toBe(json);
                expect(validateMesh(back, '+1', { expectClosed: true })).toEqual([]);
                const wall = [...back.faces.values()].find((x) => x.surface.kind === 'ruled')!;
                expect(railsOf(wall).map((r) => r.curve.type)).toEqual(['ellipse', 'ellipse']);
            });

            it('a window drawn across the seam pillar of an elliptic wall moves the pillar off it; the wall and the window are unchanged', () => {
                const e = elliptic(f);
                const [ra, rb] = railsOf(e.wall);
                const flip = resolveRailBFlip(ra, rb);
                const at = (u: number, v: number): Vector3 => {
                    const uu = ((u % 1) + 1) % 1;
                    const pa = sampleHalfEdgeAtParameters(ra, [uu])[0];
                    const pb = sampleHalfEdgeAtParameters(rb, [flip ? 1 - uu : uu])[0];
                    return pa.multiplyScalar(1 - v).addScaledVector(pb, v);
                };
                const starts = [ra, rb].map((r) => (r.curve as EllipseCurve).startAngle);
                // A window from u = −0.08 to 0.08: across the pillar at u = 0.
                const corners = [at(-0.08, 0.3), at(0.08, 0.3), at(0.08, 0.6), at(-0.08, 0.6)];
                const verts = corners.map((c) => e.mesh.addVertex(c));
                const before = new Set(e.mesh.faces.keys());
                for (let i = 0; i < 4; i++) {
                    for (const seg of sketchDrawSegment(e.mesh, verts[i], verts[(i + 1) % 4])) {
                        retagEdgeAsSurfaceTrim(e.mesh, seg, e.mesh.faces.get(e.wall.id)!);
                    }
                }
                // As the Line tool does (LineDraw): the pane on the wall is a host-patch.
                tagWindowPanesAsHostPatch(e.mesh, e.mesh.faces.get(e.wall.id)!, [...e.mesh.faces.values()].filter((x) => !before.has(x.id)));
                expect(validateMesh(e.mesh, '+1', { expectClosed: true })).toEqual([]);
                const vol = computeSignedVolume(e.mesh);
                const out = relocateClosedBandSeam(e.mesh, e.wall);
                expect(out.status).toBe('relocated');
                const rails = railsOf(e.mesh.faces.get(e.wall.id)!);
                expect(rails.map((r) => r.curve.type)).toEqual(['ellipse', 'ellipse']);
                expect(rails.map((r) => (r.curve as EllipseCurve).startAngle)).not.toEqual(starts);
                for (const r of rails) {
                    expect(offWall(e, f, r.vertex.position)).toBeLessThan(1e-9 * e.scale);
                    for (const p of sampleHalfEdgeAtParameters(r, [0.2, 0.6])) expect(offWall(e, f, p)).toBeLessThan(1e-9 * e.scale);
                }
                for (const v of verts) expect(offWall(e, f, e.mesh.vertices.get(v.id)!.position)).toBeLessThan(1e-9 * e.scale);
                expect(validateMesh(e.mesh, '+1', { expectClosed: true })).toEqual([]);
                // The same surface, re-sampled from the new pillar: the soup's
                // volume moves by no more than its chords.
                expect(Math.abs(computeSignedVolume(e.mesh) / vol - 1)).toBeLessThan(4 * DEV / Math.min(f.R, 5));
            });

            it('a copy of the elliptic cylinder is a second elliptic cylinder on its own rails', () => {
                const e = elliptic(f);
                const one = computeSignedVolume(e.mesh);
                const map = e.mesh.duplicateEntitiesMapped(new Set([...e.mesh.vertices.keys()])).vertices;
                expect(map.size).toBe(2);
                const walls = [...e.mesh.faces.values()].filter((x) => x.surface.kind === 'ruled');
                expect(walls.length).toBe(2);
                for (const w of walls) expect(railsOf(w).map((r) => r.curve.type)).toEqual(['ellipse', 'ellipse']);
                // The copy's rails are its own curve objects.
                const [w0, w1] = walls.map((w) => railsOf(w)[0].curve);
                expect(w0).not.toBe(w1);
                expect(computeEulerPoincareCounts(e.mesh).C).toBe(2);
                expect(computeSignedVolume(e.mesh) / (2 * one)).toBeCloseTo(1, 9);
            });

            it('the map back returns the circular cylinder: arcs again (D5), its volume', () => {
                const e = elliptic(f);
                expect(carryAll(e.mesh, e.M.clone().invert()).stretched).toBe(0);
                expect(railsOf(e.wall).map((r) => r.curve.type)).toEqual(['arc', 'arc']);
                expect(validateMesh(e.mesh, '+1', { expectClosed: true })).toEqual([]);
                const want = Math.PI * f.R * f.R * f.H;
                // Its arcs are chorded at 1e-3 of their own radius, at every scale.
                expect(computeSignedVolume(e.mesh)).toBeGreaterThan(want * (1 - 4 * RENDER_DEVIATION_REL));
            });

            it('a frustum carried the same way: the elliptic frustum, |det|·πH(R² + Rr + r²)/3', () => {
                const taper = 0.6;
                const e = elliptic(f, taper);
                expect(validateMesh(e.mesh, '+1', { expectClosed: true })).toEqual([]);
                for (const rail of railsOf(e.wall)) {
                    for (const p of sampleHalfEdgeAtParameters(rail, [0.1, 0.4, 0.8])) {
                        expect(offWall(e, f, p, taper)).toBeLessThan(1e-9 * e.scale);
                    }
                }
                const F = frameMatrix(f, e.mesh);
                const q = new Vector3(0.7 * f.R * Math.cos(1), 0.7 * f.R * Math.sin(1), f.H * 0.75).applyMatrix4(F).applyMatrix4(e.M);
                const uv = projectPointToRuledUV(q, e.wall)!;
                expect(Math.sqrt(uv.distSq)).toBeLessThan(1e-9 * e.scale);
                const r = f.R * taper;
                const want = (e.det * Math.PI * f.H * (f.R * f.R + f.R * r + r * r)) / 3;
                const got = computeSignedVolume(e.mesh);
                expect(got).toBeLessThanOrEqual(want * (1 + 1e-9));
                expect(got).toBeGreaterThan(want * (1 - 4 * DEV / Math.min(f.R, 5)));
            });

            it('a top turned 150° and then stretched: the image of the twisted wall, paired the same way round', () => {
                // Pairing by ruling length takes the CROSSED rulings past a
                // quarter turn; two ellipses pair by the way they run round
                // (`ClosedRailSense`), as two circles do.
                const { mesh, wall } = buildMonogonSolid({ center: f.center, axis: f.axis, radius: f.R, height: f.H });
                const F = frameMatrix(f, mesh);
                const twist = (150 * Math.PI) / 180;
                const top = new Set([...mesh.vertices.values()]
                    .filter((v) => v.position.clone().sub(f.center).dot(f.axis) > f.H / 2).map((v) => v.id));
                const turn = F.clone().multiply(new Matrix4().makeRotationZ(twist)).multiply(F.clone().invert());
                for (const v of mesh.vertices.values()) if (top.has(v.id)) v.position.applyMatrix4(turn);
                expect(carryGeometryWithVertices(mesh, top, turn).stretched).toBe(0);
                const { M, toSource } = mapOf(f, mesh);
                expect(carryAll(mesh, M).stretched).toBe(0);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                const onHyperboloid = (q: Vector3): number => {
                    const p = q.clone().applyMatrix4(toSource);
                    const v = p.z / f.H;
                    const r = f.R * Math.sqrt((1 - v) ** 2 + v * v + 2 * v * (1 - v) * Math.cos(twist));
                    return Math.abs(Math.hypot(p.x, p.y) - r);
                };
                const scale = Math.max(f.R, f.H) + f.center.length();
                // The compose soup's wall grid, and the kernel's inverse of points of the true surface.
                let worst = 0;
                for (const t of soupTriangles(mesh)) {
                    for (const p of t) {
                        const s = p.clone().applyMatrix4(toSource);
                        if (Math.abs(s.z) < 1e-9 * scale || Math.abs(s.z - f.H) < 1e-9 * scale) continue;
                        worst = Math.max(worst, onHyperboloid(p));
                    }
                }
                expect(worst).toBeLessThan(F32 * scale);
                for (const [th, v] of [[0.4, 0.3], [2.5, 0.6], [4.4, 0.5]]) {
                    const lo = new Vector3(Math.cos(th), Math.sin(th), 0).multiplyScalar(f.R);
                    const hi = new Vector3(Math.cos(th + twist), Math.sin(th + twist), 0).multiplyScalar(f.R);
                    const q = lo.multiplyScalar(1 - v).addScaledVector(hi, v).setZ(v * f.H).applyMatrix4(F).applyMatrix4(M);
                    const uv = projectPointToRuledUV(q, wall)!;
                    expect(Math.sqrt(uv.distSq)).toBeLessThan(1e-9 * scale);
                }
                // Its volume is the twisted wall's, |det|·πH·R²·(2 + cos φ)/3.
                const det = Math.abs(f.local.determinant());
                const want = (det * Math.PI * f.H * f.R * f.R * (2 + Math.cos(twist))) / 3;
                const got = computeSignedVolume(mesh);
                expect(got).toBeLessThanOrEqual(want * (1 + 1e-6));
                expect(got).toBeGreaterThan(want * (1 - 5e-3));
            });

            it('one cap stretched alone: a wall between a circle and an ellipse, volume πR²H(1 + k)/2', () => {
                const { mesh, wall } = buildMonogonSolid({ center: f.center, axis: f.axis, radius: f.R, height: f.H });
                const F = frameMatrix(f, mesh);
                const k = 1.7;
                const S = new Matrix4().makeTranslation(0, 0, f.H).multiply(new Matrix4().makeScale(k, 1, 1))
                    .multiply(new Matrix4().makeTranslation(0, 0, -f.H));
                const M = F.clone().multiply(S).multiply(F.clone().invert());
                const top = new Set([...mesh.vertices.values()]
                    .filter((v) => v.position.clone().sub(f.center).dot(f.axis) > f.H / 2).map((v) => v.id));
                for (const v of mesh.vertices.values()) if (top.has(v.id)) v.position.applyMatrix4(M);
                expect(carryGeometryWithVertices(mesh, top, M)).toEqual({ curves: 1, surfaces: 0, stretched: 0 });
                expect(railsOf(wall).map((r) => r.curve.type).sort()).toEqual(['arc', 'ellipse']);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                const want = (Math.PI * f.R * f.R * f.H * (1 + k)) / 2;
                const got = computeSignedVolume(mesh);
                expect(got).toBeLessThanOrEqual(want * (1 + 1e-6));
                expect(got).toBeGreaterThan(want * (1 - 4 * DEV / Math.min(f.R, 5)));
            });
        });
    }
});

describe('ADR-107 slice 2 — Offset raises an elliptic wall', () => {
    /** A free elliptical disc: a circle in the frame, carried through the frame's map. */
    function ellipticDisc(f: Frame) {
        const mesh = new HalfEdgeMesh();
        const { face, vertex } = mesh.makeCircleEdge(f.center, f.R, f.axis);
        const { M, det } = mapOf(f, mesh);
        // A disc keeps its plane under the in-plane part of the map only;
        // take that part (the skew frame's axis shear is dropped here).
        const flat = f.local.clone();
        flat.elements[6] = 0; flat.elements[7] = 0; // third column, x and y rows (column-major)
        const F = frameMatrix(f, mesh);
        const Min = F.clone().multiply(new Matrix4().setFromMatrix3(flat)).multiply(F.clone().invert());
        vertex.position.applyMatrix4(Min);
        expect(carryGeometryWithVertices(mesh, new Set([vertex.id]), Min).stretched).toBe(0);
        void M;
        return { mesh, face, det: Math.abs(flat.determinant()), detFull: det };
    }

    for (const f of FRAMES) {
        it(`a free elliptical disc: the sketch cap raises an elliptic cylinder, volume π·a·b·h (${f.name})`, () => {
            const { mesh, face, det } = ellipticDisc(f);
            expect(face.outerLoop!.curve.type).toBe('ellipse');
            const h = 0.7 * f.H;
            const plan = planOffset(mesh, face, h);
            expect(plan.kind).toBe('sketch-cap');
            const baseTwin = face.outerLoop!.twin!;
            const made: { topFace?: Face } = {};
            mesh.extrudeFace(face, h, made);
            closeBottomFromNullFaceLoop(mesh, baseTwin);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const wall = [...mesh.faces.values()].find((x) => x.surface.kind === 'ruled')!;
            expect(railsOf(wall).map((r) => r.curve.type)).toEqual(['ellipse', 'ellipse']);
            // The top ellipse is the base one moved by h along the disc's normal.
            const top = made.topFace!.outerLoop!.curve as EllipseCurve;
            expect(top.type).toBe('ellipse');
            const base = baseTwin.curve as EllipseCurve;
            const n = ellipseNormal(base)!;
            expect(Math.abs(top.center.clone().sub(base.center).dot(n))).toBeCloseTo(h, 9);
            expect(top.center.clone().sub(base.center).cross(n).length()).toBeLessThan(1e-9 * f.H);
            const want = det * Math.PI * f.R * f.R * h;
            const got = Math.abs(computeSignedVolume(mesh));
            expect(got).toBeLessThanOrEqual(want * (1 + 1e-9));
            expect(got).toBeGreaterThan(want * (1 - 4 * DEV / Math.min(f.R, 5)));
        });
    }

    it('an elliptical disc imprinted on a box top is raised and recessed (the sub-region bump), volume box ± π·a·b·d', () => {
        for (const d of [0.8, -0.6]) {
            const mesh = new HalfEdgeMesh();
            addCuboidShell(mesh, { min: new Vector3(-6, -4, -2), max: new Vector3(6, 4, 0) });
            const top = [...mesh.faces.values()].find((face) => mesh.getFaceVertices(face).every((v) => Math.abs(v.position.z) < 1e-9))!;
            const r = 2;
            const imprint = mesh.imprintMonogon(top, new Vector3(r, 0, 0), {
                type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: r,
                startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: new Vector3(1, 0, 0),
            }, { kind: 'planar' });
            const rim = mesh.getFaceVertices(imprint.disc)[0];
            const S = new Matrix4().makeScale(1.8, 1, 1);
            rim.position.applyMatrix4(S);
            carryGeometryWithVertices(mesh, new Set([rim.id]), S);
            const disc = mesh.faces.get(imprint.disc.id)!;
            const plan = planOffset(mesh, disc, d);
            expect(plan.kind).toBe('sub-region-bump');
            if (plan.kind !== 'sub-region-bump') return;
            extrudeFaceSubRegionBump(mesh, mesh.faces.get(plan.hostFaceId)!, mesh.halfEdges.get(plan.innerLoopHalfEdgeId)!, d);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const wall = [...mesh.faces.values()].find((x) => hasRails(x.surface)
                && [x.surface.railA, x.surface.railB].some((h) => h.curve.type === 'ellipse'));
            expect(wall?.surface.kind).toBe('ruled');
            const want = 12 * 8 * 2 + Math.PI * 1.8 * r * r * d;
            const got = computeSignedVolume(mesh);
            expect(Math.abs(got - want)).toBeLessThan(2e-3 * Math.PI * 1.8 * r * r * Math.abs(d) + 1e-9);
        }
    });

    // A taper and a cone over an ellipse were refused here until slice 3
    // (2026-10-15); they are tested in `EllipseTaper.test.ts`.
    it('still refused, typed, mesh untouched: a wall beside an ellipse (Q2)', () => {
        const f = FRAMES[1];
        const { mesh, face } = ellipticDisc(f);
        const before = JSON.stringify(mesh.toJSON());
        expect(() => offsetWall(mesh, [face], 0.2)).toThrow(/elliptical edge/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});

describe('ADR-107 slice 2 — a by-value rail pair (`trimmed-rail`) takes an uneven map', { timeout: 60_000 }, () => {
    it('a notch through a cylinder\'s rim, re-fitted, then stretched: ellipse rails by value on the image surface', async () => {
        const { monogonHost, localBox, refit, fillPoints } = await import('../bsp/TrimmedRailRefit.testutil');
        for (const tilted of [false, true]) {
            const host = monogonHost(tilted ? 'tilted' : 'plain', tilted
                ? { radius: 5, height: 8, center: new Vector3(13.7, -4.2, 6.9), axis: new Vector3(0.31, -0.52, 0.79) }
                : { radius: 5, height: 8 });
            const { mesh } = refit(host, localBox(host, new Vector3(3, -1.5, 5), new Vector3(7, 1.5, 9)));
            const trimmed = [...mesh.faces.values()].filter((x) => x.surface.kind === 'trimmed-rail');
            expect(trimmed.length).toBe(1);
            const M = host.frame.clone().multiply(new Matrix4().makeScale(1.6, 0.9, 1)).multiply(host.frame.clone().invert());
            const toSource = host.frame.clone().multiply(new Matrix4().makeScale(1.6, 0.9, 1)).invert();
            const report = carryAll(mesh, M);
            expect(report.stretched).toBe(0);
            expect(report.surfaces).toBe(1);
            const face = mesh.faces.get(trimmed[0].id)!;
            if (face.surface.kind !== 'trimmed-rail') throw new Error('kind');
            const rails = face.surface.rails;
            expect([rails.railA.type, rails.railB.type]).toEqual(['ellipse', 'ellipse']);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            // The kernel's rail readers see the by-value surface through a
            // rail view (what a decal or window on the face would host on).
            const view = railHostOf(face);
            expect(view).not.toBeNull();
            for (const [u, v] of [[0.2, 0.3], [0.6, 0.8]]) {
                const q = railPairPoint(rails, u, v);
                expect(Math.sqrt(projectPointToRuledUV(q, view!)!.distSq)).toBeLessThan(1e-9 * (13 + 13.7));
            }
            // It is drawn on its surface: every fill triangle's centroid
            // within the render deviation of the wall (the grid counts its
            // columns off the ellipse rails).
            const fill = fillPoints(mesh, face);
            expect(fill.length).toBeGreaterThan(0);
            let sag = 0;
            for (let i = 0; i + 2 < fill.length; i += 3) {
                const c = fill[i].clone().add(fill[i + 1]).add(fill[i + 2]).divideScalar(3).applyMatrix4(toSource);
                sag = Math.max(sag, Math.abs(Math.hypot(c.x, c.y) - 5));
            }
            expect(sag).toBeLessThan(2 * DEV);
            // Its boundary vertices are on the image of the analytic wall.
            let h = face.outerLoop!;
            do {
                const p = h.vertex.position.clone().applyMatrix4(toSource);
                expect(Math.abs(Math.hypot(p.x, p.y) - 5)).toBeLessThan(1e-9 * (13 + 13.7));
                h = h.next!;
            } while (h !== face.outerLoop);
            // A rigid placement (bake) moves the by-value ellipses with it.
            const placed = new HalfEdgeMesh();
            placed.fromJSON(mesh.toJSON());
            const R0 = new Matrix4().makeRotationAxis(new Vector3(0.2, 0.9, -0.3).normalize(), 0.8).setPosition(40, -7, 3);
            bakeRigidTransform(placed, R0);
            expect(validateMesh(placed, '+1', { expectClosed: true })).toEqual([]);
            const back0 = toSource.clone().multiply(R0.clone().invert());
            const pf = placed.faces.get(face.id)!;
            if (pf.surface.kind !== 'trimmed-rail') throw new Error('kind');
            for (const u of [0.1, 0.5, 0.9]) {
                const q = railPairPoint(pf.surface.rails, u, 0.5).applyMatrix4(back0);
                expect(Math.abs(Math.hypot(q.x, q.y) - 5)).toBeLessThan(1e-9 * (13 + 13.7 + 40));
            }
            // The by-value rails survive save / load.
            const json = JSON.stringify(mesh.toJSON());
            const back = new HalfEdgeMesh();
            back.fromJSON(JSON.parse(json));
            expect(JSON.stringify(back.toJSON())).toBe(json);
            for (const c of [rails.railA, rails.railB]) {
                if (c.type !== 'ellipse') throw new Error('kind');
                expect(JSON.stringify(edgeCurveToJSON(edgeCurveFromJSON(edgeCurveToJSON(c))))).toBe(JSON.stringify(edgeCurveToJSON(c)));
            }
        }
    });
});

describe('ADR-107 slice 2 — the probe agrees with the carry', () => {
    it('carryWouldStretch is 0 for an uneven map of a whole cylinder, and changes nothing', () => {
        const f = FRAMES[2];
        const { mesh } = buildMonogonSolid({ center: f.center, axis: f.axis, radius: f.R, height: f.H });
        const { M } = mapOf(f, mesh);
        const before = JSON.stringify(mesh.toJSON());
        expect(carryWouldStretch(mesh, new Set([...mesh.vertices.keys()]), M)).toBe(0);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
