/**
 * ADR-106 Q4 (decision 2026-10-05) — a plane that cuts a curved wall
 * in a baked Boolean comes back as ONE edge with the true curve:
 *
 * - an ellipse (ADR-107) where the wall is a cylinder or a cone over a
 *   conic and the plane cuts it in one (right and oblique cylinders,
 *   frustums);
 * - a `surface-intersection` edge on the wall and the plane (standing as
 *   flat rails) otherwise: a cone's parabola and hyperbola, a twisted
 *   wall, a Bézier-railed wall.
 *
 * Ground truth never reads the solver: every curve point is checked
 * against the fixture's own implicit equations (distance from the
 * analytic wall, the plane's equation), volumes against closed forms or a
 * quadrature of the analytic solid. Each fixture runs axis-aligned,
 * rotated and off-origin, and at building scale (×25) tilted ~300 off
 * origin.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { raycastFace } from '../half-edge/RuledSurface';
import { planOffset } from '../half-edge/OffsetPlan';
import { trimmedRailImplOrNull } from '../half-edge/TrimmedRailCore';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { projectToRailPair, type RailPairValue } from '../math/RailPairSurface';
import { meshDifference } from './MeshBoolean';
import { tessellateMeshForBsp } from './TessellationGateway';
import type { TrimmedRailRefitReport } from './TrimmedRailRefit';
import { emptyRefitReport } from './RefitReportStart';
import { monogonHost, openSoupEdges, fillPoints } from './TrimmedRailRefit.testutil';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

const T = 300_000;
beforeAll(async () => { await loadDevelopedArcEvaluator(); });

interface Frame { name: string; k: number; origin: Vector3; tilt: number }
const FRAMES: Frame[] = [
    { name: 'axis-aligned', k: 1, origin: new Vector3(), tilt: 0 },
    { name: 'rotated, off-origin', k: 1, origin: new Vector3(40, -25, 12), tilt: 0.7 },
    { name: 'building scale, tilted, ~300 off origin', k: 25, origin: new Vector3(260, -150, 40), tilt: 1.9 },
];
const SPIN = new Vector3(1, 2, 3).normalize();
const D = (f: Frame, x: number, y: number, z: number) => new Vector3(x, y, z).applyAxisAngle(SPIN, f.tilt);
const P = (f: Frame, x: number, y: number, z: number) => D(f, x, y, z).multiplyScalar(f.k).add(f.origin);

/** A plane in a fixture's local (unscaled) frame; the cutter removes `n·(x − p) > 0`. */
interface Cut { p: Vector3; n: Vector3 }

/**
 * A fixture: its mesh, placed by `rigid · scale(k)` from a local frame in
 * which the analytic wall is `offWall(q) = 0`.
 */
interface Fixture {
    mesh: HalfEdgeMesh;
    rigid: Matrix4;
    k: number;
    /** Signed distance of a LOCAL point from the analytic wall (local units). */
    offWall(q: Vector3): number;
    /** A length scale of the world coordinates, for tolerances. */
    scale: number;
}
const toLocal = (fx: Fixture, p: Vector3): Vector3 =>
    p.clone().applyMatrix4(fx.rigid.clone().invert()).divideScalar(fx.k);

/** A cuboid given in the fixture's local frame. */
function localCuboid(fx: Fixture, min: Vector3, max: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: min.clone().multiplyScalar(fx.k), max: max.clone().multiplyScalar(fx.k) });
    bakeRigidTransform(mesh, fx.rigid);
    return mesh;
}

/** A big box on the far side of `cut` (the half-space `n·(x − p) > 0`). */
function halfSpace(fx: Fixture, cut: Cut): HalfEdgeMesh {
    const n = cut.n.clone().normalize();
    const t = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const e1 = t.addScaledVector(n, -t.dot(n)).normalize();
    const e2 = new Vector3().crossVectors(n, e1);
    const L = 30 * fx.k;
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, -L, -L), max: new Vector3(L, L, L) });
    const plane = new Matrix4().makeBasis(n, e1, e2).setPosition(cut.p.clone().multiplyScalar(fx.k));
    bakeRigidTransform(mesh, fx.rigid.clone().multiply(plane));
    return mesh;
}

function run(a: HalfEdgeMesh, b: HalfEdgeMesh): { mesh: HalfEdgeMesh; report: TrimmedRailRefitReport } {
    const report = emptyRefitReport();
    const r = meshDifference(a, b, { refitCurvedFaces: true, refitReport: report });
    if (!r.ok) throw new Error(`Boolean failed: ${r.reason} ${(r as { detail?: string }).detail ?? ''}`);
    return { mesh: r.mesh, report };
}

const count = (xs: string[]): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const x of xs) out[x] = (out[x] ?? 0) + 1;
    return out;
};
const faceKinds = (m: HalfEdgeMesh) => count([...m.faces.values()].map((f) => f.surface.kind));
const edgeKinds = (m: HalfEdgeMesh) => count([...m.halfEdges.values()]
    .filter((h) => !h.twin || h.id < h.twin.id).map((h) => h.curve.type));
const curvedFace = (m: HalfEdgeMesh): Face => [...m.faces.values()].find((f) => f.surface.kind === 'trimmed-rail')!;
const capOf = (m: HalfEdgeMesh, kind: string): Face => [...m.faces.values()].find((x) =>
    x.surface.kind === 'planar' && m.getFaceHalfEdges(x).some((h) => h.curve.type === kind))!;

/** Every edge between a re-fitted wall and a flat face (the wall's half). */
function wallRims(m: HalfEdgeMesh): HalfEdge[] {
    return [...m.halfEdges.values()].filter((h) =>
        h.face?.surface.kind === 'trimmed-rail' && h.twin?.face?.surface.kind === 'planar');
}

/**
 * The common contract: valid and closed, nothing faceted and nothing left
 * as chords; every edge between the wall and a flat face is a rail or a
 * section arc, a ruling, or the cut's own curve (`kind`); every point of
 * every cut curve is on the analytic wall and on the plane.
 */
function expectCut(fx: Fixture, cut: Cut, mesh: HalfEdgeMesh, report: TrimmedRailRefitReport, kind: 'ellipse' | 'surface-intersection'): void {
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    expect(report.bailed).toEqual([]);
    expect(report.stillFacetedCount).toBe(0);
    expect(report.chords).toBeUndefined();
    expect(openSoupEdges(mesh)).toBe(0);
    // `exact` in local units.
    const exact = (1e-9 * fx.scale) / fx.k;
    const n = cut.n.clone().normalize();
    let cutCurves = 0;
    for (const h of wallRims(mesh)) {
        const rails = (h.face!.surface as { rails: RailPairValue }).rails;
        const pts = tessellateHalfEdge(h, 1e-4 * fx.k, mesh);
        if (h.curve.type === 'line') {
            // A straight rim is a ruling of the wall (both ends on one
            // ruling) or a section along a straight rail (both at one `v`),
            // never a chord.
            const a = projectToRailPair(rails, pts[0]), b = projectToRailPair(rails, pts[pts.length - 1]);
            const du = Math.abs(a.u - b.u);
            expect(Math.min(Math.min(du, 1 - du), Math.abs(a.v - b.v))).toBeLessThan(1e-6);
            continue;
        }
        // A rail or a section: the existing readings.
        if (h.curve.type === 'arc' || h.curve.type === 'bezier-cubic') continue;
        expect(h.curve.type).toBe(kind);
        cutCurves++;
        for (const p of pts) {
            const q = toLocal(fx, p);
            expect(Math.abs(fx.offWall(q))).toBeLessThan(exact);
            expect(Math.abs(n.dot(q.clone().sub(cut.p)))).toBeLessThan(exact);
        }
    }
    expect(cutCurves).toBeGreaterThan(0);
}

// ─── Hosts ───────────────────────────────────────────────────────────

const R = 5, H = 8;

/** A cylinder (taper 1), frustum (taper < 1) or oblique cylinder (`shear`, local) in frame `f`. */
function revolution(f: Frame, taper = 1, shear?: Vector3): Fixture & { shear: Vector3 } {
    const host = monogonHost('h', {
        radius: R * f.k, height: H * f.k, taper, center: P(f, 0, 0, 0), axis: D(f, 0, 0, 1),
        shear: shear ? D(f, shear.x, shear.y, 0).multiplyScalar(f.k) : undefined,
    });
    // The host's frame has x through its seam; its shear is given in it.
    const sh = host.shear.clone().divideScalar(f.k);
    return {
        mesh: host.mesh, rigid: host.frame, k: f.k, shear: sh,
        scale: (R + H) * f.k + f.origin.length(),
        offWall(q) {
            const t = q.z / H;
            return Math.hypot(q.x - sh.x * t, q.y - sh.y * t) - R * (1 + (taper - 1) * t);
        },
    };
}

const rigidOf = (f: Frame) => new Matrix4().makeRotationAxis(SPIN, f.tilt).setPosition(f.origin);

/** An 8 × 8 × 6 box whose top corner (4, 4, 6) is lifted by 1: its top is a twisted quad. */
function twistedBox(f: Frame): Fixture {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(-4, -4, 0).multiplyScalar(f.k), max: new Vector3(4, 4, 6).multiplyScalar(f.k) });
    for (const v of mesh.vertices.values()) {
        if (v.position.x > 3 * f.k && v.position.y > 3 * f.k && v.position.z > 5 * f.k) v.position.z += f.k;
    }
    const rigid = rigidOf(f);
    bakeRigidTransform(mesh, rigid);
    return {
        mesh, rigid, k: f.k, scale: 14 * f.k + f.origin.length(),
        offWall: (q) => q.z - (6 + ((q.x + 4) * (q.y + 4)) / 64),
    };
}

const BEZ = [new Vector3(-4, -3, 0), new Vector3(-2, 4, 0), new Vector3(2, 4, 0), new Vector3(4, -3, 0)];
const bez = (t: number): Vector3 => {
    const s = 1 - t;
    return new Vector3().addScaledVector(BEZ[0], s * s * s).addScaledVector(BEZ[1], 3 * s * s * t)
        .addScaledVector(BEZ[2], 3 * s * t * t).addScaledVector(BEZ[3], t * t * t);
};
/** Distance in plan from `q` to the Bézier (a dense scan, then golden section). */
function planDistanceToBezier(q: Vector3): number {
    const d = (t: number) => Math.hypot(bez(t).x - q.x, bez(t).y - q.y);
    const N = 4000;
    let best = 0;
    for (let i = 1; i <= N; i++) if (d(i / N) < d(best / N)) best = i;
    let lo = Math.max(0, (best - 1) / N), hi = Math.min(1, (best + 1) / N);
    const g = (Math.sqrt(5) - 1) / 2;
    for (let i = 0; i < 80; i++) {
        const a = hi - g * (hi - lo), b = lo + g * (hi - lo);
        if (d(a) <= d(b)) hi = b; else lo = a;
    }
    return d((lo + hi) / 2);
}
/** The apex of the triangle whose base is the Bézier. */
const APEX = new Vector3(0, -5, 0);
/** A prism over that triangle, 8 deep (the profile winds clockwise, so it extrudes to z ∈ [−8, 0]). */
function bezierPrism(f: Frame): Fixture {
    const mesh = new HalfEdgeMesh();
    const c = BEZ.map((p) => p.clone().multiplyScalar(f.k)) as BezierCurve['controls'];
    const a = mesh.addVertex(c[0].clone());
    const b = mesh.makeEdgeVertex(a, c[3].clone()).vertex;
    const apex = mesh.makeEdgeVertex(b, APEX.clone().multiplyScalar(f.k)).vertex;
    mesh.makeFaceEdge(apex, a);
    const disk = [...mesh.faces.values()][0];
    const base = mesh.findHalfEdge(a, b)!;
    const curve: BezierCurve = { type: 'bezier-cubic', controls: c };
    base.curve = curve; base.twin!.curve = curve;
    disk.surface = { kind: 'planar' };
    const twin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 8 * f.k);
    closeBottomFromNullFaceLoop(mesh, twin);
    const rigid = rigidOf(f);
    bakeRigidTransform(mesh, rigid);
    return { mesh, rigid, k: f.k, scale: 16 * f.k + f.origin.length(), offWall: planDistanceToBezier };
}

// ─── Ground truth ────────────────────────────────────────────────────

/** Length of `[lo, hi] ∩ {z : n·((x, y, z) − p) ≤ 0}`. */
function keptHeight(x: number, y: number, lo: number, hi: number, cut: Cut): number {
    const n = cut.n.clone().normalize();
    const rhs = n.dot(cut.p) - n.x * x - n.y * y;
    if (n.z > 0) return Math.max(0, Math.min(hi, rhs / n.z) - lo);
    if (n.z < 0) return Math.max(0, hi - Math.max(lo, rhs / n.z));
    return rhs >= 0 ? hi - lo : 0;
}

/** Volume of the frustum (bottom R, top `taper·R`, height H) the cut keeps: polar midpoint quadrature. */
function frustumVolume(taper: number, cut: Cut): number {
    const NR = 1200, NT = 2400;
    let v = 0;
    for (let i = 0; i < NR; i++) {
        const rho = ((i + 0.5) / NR) * R;
        const top = taper === 1 ? H : Math.min(H, ((R - rho) / (R - taper * R)) * H);
        let ring = 0;
        for (let j = 0; j < NT; j++) {
            const th = ((j + 0.5) / NT) * 2 * Math.PI;
            ring += keptHeight(rho * Math.cos(th), rho * Math.sin(th), 0, top, cut);
        }
        v += ring * rho;
    }
    return v * (R / NR) * ((2 * Math.PI) / NT);
}

/** Volume of the twisted box the cut keeps: midpoint quadrature over its plan. */
function twistedVolume(cut: Cut): number {
    const N = 1500;
    let v = 0;
    for (let i = 0; i < N; i++) {
        const x = -4 + ((i + 0.5) / N) * 8;
        for (let j = 0; j < N; j++) {
            const y = -4 + ((j + 0.5) / N) * 8;
            v += keptHeight(x, y, 0, 6 + ((x + 4) * (y + 4)) / 64, cut);
        }
    }
    return v * (8 / N) ** 2;
}

/** Area and centroid of the Bézier triangle's plan (Green's theorem on a dense outline). */
function bezierPlan(): { area: number; cx: number; cy: number } {
    const ring: Vector3[] = [];
    const N = 200_000;
    for (let i = 0; i <= N; i++) ring.push(bez(i / N));
    ring.push(APEX.clone());
    let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        const c = p.x * q.y - q.x * p.y;
        a += c; cx += (p.x + q.x) * c; cy += (p.y + q.y) * c;
    }
    return { area: Math.abs(a / 2), cx: cx / (3 * a), cy: cy / (3 * a) };
}

// ─── The ellipse cases ───────────────────────────────────────────────

/** A plane tilted ~20° off square, through the axis at height 5. */
const SLICE: Cut = { p: new Vector3(0, 0, 5), n: new Vector3(0.3, 0.2, 1) };

describe.each(FRAMES)('ADR-106 Q4 — a plane through a cylinder or a cone over a circle is an ellipse — $name', (f) => {
    const k3 = f.k ** 3;

    it('right cylinder: three faces, the cap bounded by ONE elliptic self-loop; volume and cap area the closed forms', () => {
        const fx = revolution(f);
        const { mesh, report } = run(fx.mesh, halfSpace(fx, SLICE));
        expect(faceKinds(mesh)).toEqual({ planar: 2, 'trimmed-rail': 1 });
        expect(edgeKinds(mesh)).toEqual({ arc: 1, ellipse: 1, line: 1 });
        expectCut(fx, SLICE, mesh, report, 'ellipse');
        const ellipse = [...mesh.halfEdges.values()].find((h) => h.curve.type === 'ellipse')!;
        expect(ellipse.twin!.vertex).toBe(ellipse.vertex);
        // The plane meets the axis at height 5: πR²·5.
        const truth = Math.PI * R * R * 5 * k3;
        expect(Math.abs(computeSignedVolume(mesh) - truth) / truth).toBeLessThan(2e-3);
        // The cap is an ellipse of semi-axes R and R / cos(tilt).
        const area = (Math.PI * R * R * f.k * f.k) / SLICE.n.clone().normalize().z;
        expect(Math.abs(computeFaceSurfaceArea(mesh, capOf(mesh, 'ellipse')) - area) / area).toBeLessThan(1e-6);
    }, T);

    it('frustum: the cone\'s ellipse; volume the quadrature of the analytic solid', () => {
        const fx = revolution(f, 0.6);
        const { mesh, report } = run(fx.mesh, halfSpace(fx, SLICE));
        expect(faceKinds(mesh)).toEqual({ planar: 2, 'trimmed-rail': 1 });
        expect(edgeKinds(mesh)).toEqual({ arc: 1, ellipse: 1, line: 1 });
        expectCut(fx, SLICE, mesh, report, 'ellipse');
        const truth = frustumVolume(0.6, SLICE) * k3;
        expect(Math.abs(computeSignedVolume(mesh) - truth) / truth).toBeLessThan(2e-3);
    }, T);

    it('oblique cylinder: still an ellipse; volume πR²·(n·p) / (n_z + a·n_x + b·n_y)', () => {
        const fx = revolution(f, 1, new Vector3(2, 0.7, 0));
        const { mesh, report } = run(fx.mesh, halfSpace(fx, SLICE));
        expect(faceKinds(mesh)).toEqual({ planar: 2, 'trimmed-rail': 1 });
        expect(edgeKinds(mesh)).toEqual({ arc: 1, ellipse: 1, line: 1 });
        expectCut(fx, SLICE, mesh, report, 'ellipse');
        const n = SLICE.n.clone().normalize();
        const a = fx.shear.x / H, b = fx.shear.y / H;
        const truth = ((Math.PI * R * R * n.dot(SLICE.p)) / (n.z + a * n.x + b * n.y)) * k3;
        expect(Math.abs(computeSignedVolume(mesh) - truth) / truth).toBeLessThan(2e-3);
    }, T);

    it('a tilted notch, wide or narrow, in the wall of a cylinder or a frustum: one edge per cutter face, an ellipse where the plane is steeper than the wall\'s generators', () => {
        const tilt = new Matrix4().makeRotationAxis(new Vector3(1, 0.4, 0.2).normalize(), 0.45);
        const c = new Vector3(0, 5, 4);
        // The box's corners in the host's local frame, turned about its center.
        const place = new Matrix4().makeTranslation(c.x, c.y, c.z).multiply(tilt).multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
        // (A notch 0.24 wide lies within one facet column of the Boolean:
        // its top and bottom are each ONE chord there, still an ellipse here.)
        for (const [taper, half] of [[1, 1.5], [0.6, 1.5], [1, 0.12], [0.6, 0.12]]) {
            const fx = revolution(f, taper);
            const box = new HalfEdgeMesh();
            addCuboidShell(box, { min: new Vector3(-half, 3, 2), max: new Vector3(half, 7, 6) });
            for (const v of box.vertices.values()) v.position.applyMatrix4(place).multiplyScalar(f.k);
            bakeRigidTransform(box, fx.rigid);
            const { mesh, report } = run(fx.mesh, box);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(report.bailed).toEqual([]);
            expect(report.chords).toBeUndefined();
            const wall = [...mesh.faces.values()].find((x) => x.innerLoops.length === 1)!;
            const rim = mesh.getFaceHalfEdges(wall, 0);
            expect(rim).toHaveLength(4);
            // A plane cuts a cone in an ellipse exactly when it makes a larger
            // angle with the axis than the generators do (`β`); a cylinder's
            // generators are parallel to the axis (`β = 0`).
            const beta = Math.atan2(R - taper * R, H);
            for (const h of rim) {
                const corners = h.twin!.face!.outerLoop ? mesh.getFaceVertices(h.twin!.face!, 'outer').map((v) => toLocal(fx, v.position)) : [];
                const nrm = new Vector3();
                for (let i = 0; i < corners.length; i++) {
                    const a = corners[i], b = corners[(i + 1) % corners.length];
                    nrm.x += (a.y - b.y) * (a.z + b.z); nrm.y += (a.z - b.z) * (a.x + b.x); nrm.z += (a.x - b.x) * (a.y + b.y);
                }
                const steep = Math.asin(Math.abs(nrm.normalize().z)) > beta;
                expect(h.curve.type).toBe(steep ? 'ellipse' : 'surface-intersection');
                for (const p of tessellateHalfEdge(h, 1e-4 * f.k, mesh)) {
                    expect(Math.abs(fx.offWall(toLocal(fx, p)))).toBeLessThan((1e-9 * fx.scale) / f.k);
                }
            }
            if (taper === 1) expect(rim.map((h) => h.curve.type)).toEqual(['ellipse', 'ellipse', 'ellipse', 'ellipse']);
        }
    }, T);

    it('downstream: save / load is a fixed point, a pick lands on the cap\'s plane, the wall is drawn on the wall, and a second Boolean through the ellipse works', () => {
        const n = SLICE.n.clone().normalize();
        for (const taper of [1, 0.6]) {
            const fx = revolution(f, taper);
            const { mesh } = run(fx.mesh, halfSpace(fx, SLICE));
            const json = mesh.toJSON();
            const loaded = new HalfEdgeMesh();
            loaded.fromJSON(JSON.parse(JSON.stringify(json)));
            expect(validateMesh(loaded, '+1', { expectClosed: true })).toEqual([]);
            expect(JSON.stringify(loaded.toJSON())).toBe(JSON.stringify(json));
            // A pick straight down the axis lands on the cap, in its plane.
            const cap = capOf(mesh, 'ellipse');
            const toWorld = (x: number, y: number, z: number) => new Vector3(x, y, z).multiplyScalar(f.k).applyMatrix4(fx.rigid);
            const from = toWorld(0.4, 0.3, 20);
            const ray = new Ray(from, toWorld(0.4, 0.3, 0).sub(from).normalize());
            const hit = new Vector3();
            expect(raycastFace(cap, mesh.getFaceVertices(cap, 'outer'), ray, hit)).toBeTruthy();
            expect(Math.abs(n.dot(toLocal(fx, hit).sub(SLICE.p)))).toBeLessThan((1e-9 * fx.scale) / f.k);
            // The wall's fill is within the render budget of the analytic wall.
            for (const p of fillPoints(mesh, curvedFace(mesh))) {
                expect(Math.abs(fx.offWall(toLocal(fx, p))) * f.k).toBeLessThan(1.5 * CHORD_5MM);
            }
            // As a Boolean operand, every polygon of the (convex) solid faces
            // away from a point inside it: none along the rim faces in.
            const inside = new Vector3(0, 0, 2).multiplyScalar(f.k).applyMatrix4(fx.rigid);
            const inward = tessellateMeshForBsp(mesh, 'A').filter((poly) => {
                const c = poly.vertices.reduce((s, v) => s.add(v), new Vector3()).divideScalar(poly.vertices.length);
                return poly.normal.dot(c.sub(inside)) < 0;
            });
            expect(inward).toHaveLength(0);
            // Second Booleans straddling the ellipse: on the far side from
            // the seam, and down through the cap beside the axis.
            for (const [min, max] of [
                [new Vector3(-R - 1, -0.6, 3), new Vector3(-R + 1.2, 0.6, 9)],
                [new Vector3(-1, 3, 3), new Vector3(1, 7, 12)],
            ]) {
                const again = run(mesh, localCuboid(fx, min, max));
                expect(validateMesh(again.mesh, '+1', { expectClosed: true })).toEqual([]);
                expect(again.report.stillFacetedCount).toBe(0);
                expect(computeSignedVolume(again.mesh)).toBeLessThan(computeSignedVolume(mesh));
            }
        }
    }, T);

    it('Offset of the wall carries its ellipse: the cap\'s rim is the plane\'s section of the offset wall', () => {
        const n = SLICE.n.clone().normalize();
        for (const taper of [1, 0.6]) {
            const fx = revolution(f, taper);
            const { mesh } = run(fx.mesh, halfSpace(fx, SLICE));
            // The radial distance a normal offset `d` moves the wall.
            const radial = (d: number) => (taper === 1 ? d : d * Math.hypot(H, R - taper * R) / H);
            for (const d of [0.5, -0.5]) {
                const m = new HalfEdgeMesh();
                m.fromJSON(mesh.toJSON());
                const wall = curvedFace(m);
                expect(planOffset(m, wall, d * f.k).kind).toBe('rail-offset');
                trimmedRailImplOrNull()!.offset.offset(m, wall, d * f.k);
                expect(validateMesh(m, '+1', { expectClosed: true })).toEqual([]);
                const el = m.getFaceHalfEdges(wall).find((h) => h.curve.type === 'ellipse')!;
                expect(el).toBeDefined();
                for (const p of tessellateHalfEdge(el, 1e-4 * f.k, m)) {
                    const q = toLocal(fx, p);
                    expect(Math.abs(fx.offWall(q) - radial(d))).toBeLessThan((1e-9 * fx.scale) / f.k);
                    expect(Math.abs(n.dot(q.clone().sub(SLICE.p)))).toBeLessThan((1e-9 * fx.scale) / f.k);
                }
            }
        }
    }, T);
});

// ─── The surface-intersection cases ──────────────────────────────────

describe.each(FRAMES)('ADR-106 Q4 — any other plane cut is a surface-intersection edge on the wall and the plane — $name', (f) => {
    const k3 = f.k ** 3;

    it('frustum, a plane along the axis: two hyperbolas from rim to rim', () => {
        const cut: Cut = { p: new Vector3(1.5, 0, 0), n: new Vector3(1, 0, 0) };
        const fx = revolution(f, 0.6);
        const { mesh, report } = run(fx.mesh, halfSpace(fx, cut));
        expect(faceKinds(mesh)).toEqual({ planar: 3, 'trimmed-rail': 1 });
        expect(edgeKinds(mesh)).toEqual({ arc: 2, line: 2, 'surface-intersection': 2 });
        expectCut(fx, cut, mesh, report, 'surface-intersection');
        const truth = frustumVolume(0.6, cut) * k3;
        expect(Math.abs(computeSignedVolume(mesh) - truth) / truth).toBeLessThan(2e-3);
        // As a Boolean operand, no polygon of the (convex) solid faces in.
        const inside = new Vector3(0, 0, 2).multiplyScalar(f.k).applyMatrix4(fx.rigid);
        expect(tessellateMeshForBsp(mesh, 'A').filter((poly) => {
            const c = poly.vertices.reduce((s, v) => s.add(v), new Vector3()).divideScalar(poly.vertices.length);
            return poly.normal.dot(c.sub(inside)) < 0;
        })).toHaveLength(0);
        // Save / load, and a second Boolean across a hyperbola.
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect(validateMesh(loaded, '+1', { expectClosed: true })).toEqual([]);
        expect(JSON.stringify(loaded.toJSON())).toBe(JSON.stringify(mesh.toJSON()));
        const again = run(mesh, localCuboid(fx, new Vector3(0.5, 2.5, 3), new Vector3(2.5, 6, 5)));
        expect(validateMesh(again.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(again.report.stillFacetedCount).toBe(0);
    }, T);

    it('frustum, a plane along a generator: a parabola', () => {
        // Parallel to the generator from (−5, 0, 0) to (−3, 0, 8).
        const cut: Cut = { p: new Vector3(3.5, 0, 0), n: new Vector3(8, 0, -2) };
        const fx = revolution(f, 0.6);
        const { mesh, report } = run(fx.mesh, halfSpace(fx, cut));
        expect(edgeKinds(mesh)['surface-intersection']).toBeGreaterThanOrEqual(1);
        expect(edgeKinds(mesh).ellipse).toBeUndefined();
        expectCut(fx, cut, mesh, report, 'surface-intersection');
        const truth = frustumVolume(0.6, cut) * k3;
        expect(Math.abs(computeSignedVolume(mesh) - truth) / truth).toBeLessThan(2e-3);
    }, T);

    it('Offset of a frustum wall cut by a plane along its axis: each hyperbola stays on that plane', () => {
        const cut: Cut = { p: new Vector3(1.5, 0, 0), n: new Vector3(1, 0, 0) };
        const fx = revolution(f, 0.6);
        const { mesh } = run(fx.mesh, halfSpace(fx, cut));
        const radial = (d: number) => d * Math.hypot(H, R - 0.6 * R) / H;
        for (const d of [0.5, -0.5]) {
            const m = new HalfEdgeMesh();
            m.fromJSON(mesh.toJSON());
            const wall = curvedFace(m);
            expect(planOffset(m, wall, d * f.k).kind).toBe('rail-offset');
            trimmedRailImplOrNull()!.offset.offset(m, wall, d * f.k);
            expect(validateMesh(m, '+1', { expectClosed: true })).toEqual([]);
            const shared = m.getFaceHalfEdges(wall).filter((h) => h.curve.type === 'surface-intersection');
            expect(shared).toHaveLength(2);
            for (const h of shared) {
                for (const p of tessellateHalfEdge(h, 1e-4 * f.k, m)) {
                    const q = toLocal(fx, p);
                    expect(Math.abs(fx.offWall(q) - radial(d))).toBeLessThan((1e-8 * fx.scale) / f.k);
                    expect(Math.abs(q.x - 1.5)).toBeLessThan((1e-9 * fx.scale) / f.k);
                }
            }
        }
    }, T);

    it('a twisted wall: the plane\'s curve across it; volume the quadrature', () => {
        const cut: Cut = { p: new Vector3(2, 1, 6.5), n: new Vector3(1, 0.5, 0.6) };
        const fx = twistedBox(f);
        const { mesh, report } = run(fx.mesh, halfSpace(fx, cut));
        expect(faceKinds(mesh)['trimmed-rail']).toBe(1);
        expect(edgeKinds(mesh)['surface-intersection']).toBeGreaterThanOrEqual(1);
        expectCut(fx, cut, mesh, report, 'surface-intersection');
        const truth = twistedVolume(cut) * k3;
        expect(Math.abs(computeSignedVolume(mesh) - truth) / truth).toBeLessThan(2e-3);
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect(validateMesh(loaded, '+1', { expectClosed: true })).toEqual([]);
    }, T);

    it('a Bézier-railed wall: the plane\'s curve across it; volume (n·p − n_x·x̄ − n_y·ȳ)/n_z + 8 over the plan', () => {
        const cut: Cut = { p: new Vector3(0, 0, -3), n: new Vector3(0.3, 0.2, 1) };
        const fx = bezierPrism(f);
        const { mesh, report } = run(fx.mesh, halfSpace(fx, cut));
        expect(faceKinds(mesh)['trimmed-rail']).toBe(1);
        expect(edgeKinds(mesh)['surface-intersection']).toBe(1);
        expectCut(fx, cut, mesh, report, 'surface-intersection');
        const n = cut.n.clone().normalize();
        const plan = bezierPlan();
        const truth = ((n.dot(cut.p) - n.x * plan.cx - n.y * plan.cy) / n.z + 8) * plan.area * k3;
        expect(Math.abs(computeSignedVolume(mesh) - truth) / truth).toBeLessThan(2e-3);
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect(validateMesh(loaded, '+1', { expectClosed: true })).toEqual([]);
    }, T);
});
