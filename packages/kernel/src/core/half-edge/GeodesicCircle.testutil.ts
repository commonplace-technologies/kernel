/**
 * Fixtures and independent measures for the ADR-108 D7 geodesic-circle
 * tests: walls that do not unroll (a hyperbolic paraboloid `z = xy`, a
 * general twisted quad, a ruled band between tilted circles) in three
 * frames, and a geodesic distance computed WITHOUT the evaluator under
 * test (a discrete energy-minimizing path).
 * @internal
 */
import { Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { hasRails } from './FaceSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { projectPointToRuledUV } from './PointLocation';
import { buildMonogonSolid, perpendicular } from './DevelopedArcTrim.testutil';
import { addCuboidShell } from './CuboidBuilder';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';
import { setEdgeCurve } from './RadialRingCore';

/**
 * A placement: rigid motion `rot`, `offset`, and a uniform scale `k`.
 * @internal
 */
export interface Frame {
    name: string;
    rot: Quaternion;
    offset: Vector3;
    k: number;
}

/** @internal */
export const FRAMES: Frame[] = [
    { name: 'axis-aligned', rot: new Quaternion(), offset: new Vector3(), k: 1 },
    {
        name: 'rotated about a skew axis, off-origin',
        rot: new Quaternion().setFromAxisAngle(new Vector3(0.31, -0.52, 0.79).normalize(), 0.7),
        offset: new Vector3(13.7, -4.2, 6.9),
        k: 1,
    },
    {
        name: 'building scale, tilted, off-origin',
        rot: new Quaternion().setFromAxisAngle(new Vector3(0.6, 0.2, 0.77).normalize(), 0.4),
        offset: new Vector3(250, -130, 12),
        k: 12,
    },
];

/**
 * Local → world under `f`.
 * @internal
 */
export function place(f: Frame, p: Vector3): Vector3 {
    return p.clone().multiplyScalar(f.k).applyQuaternion(f.rot).add(f.offset);
}

/**
 * World → local under `f`.
 * @internal
 */
export function unplace(f: Frame, p: Vector3): Vector3 {
    return p.clone().sub(f.offset).applyQuaternion(f.rot.clone().invert()).divideScalar(f.k);
}

/**
 * A wall that does not unroll.
 * @internal
 */
export interface GWall {
    name: string;
    frame: Frame;
    mesh: HalfEdgeMesh;
    host: Face;
    /** A length on the model's scale. */
    scale: number;
    /** The center the tests use, `(u, v)`. */
    center: [number, number];
}

function quad(f: Frame, corners: Vector3[]): { mesh: HalfEdgeMesh; host: Face } {
    const mesh = new HalfEdgeMesh();
    const first = mesh.addVertex(place(f, corners[0]));
    let prev = first;
    for (let i = 1; i < 4; i++) prev = mesh.makeEdgeVertex(prev, place(f, corners[i])).vertex;
    mesh.makeFaceEdge(prev, first);
    const host = [...mesh.faces.values()].find((x) => hasRails(x.surface));
    if (!host) throw new Error('quad: no rail face');
    return { mesh, host };
}

/**
 * The hyperbolic paraboloid `z = x·y` over `[−2, 2]²` (local), as a twisted
 * quad: the bilinear patch through its four corners IS that surface. `K`
 * at the origin is `−1` (local), `−1/k²` placed.
 * @internal
 */
export function hyparSheet(f: Frame): GWall & { offSurface: (p: Vector3) => number } {
    const { mesh, host } = quad(f, [
        new Vector3(-2, -2, 4), new Vector3(2, -2, -4), new Vector3(2, 2, 4), new Vector3(-2, 2, -4),
    ]);
    const uv = projectPointToRuledUV(place(f, new Vector3()), host);
    if (!uv) throw new Error('hyparSheet: origin not on the surface');
    return {
        name: `hypar z = xy (${f.name})`, frame: f, mesh, host, scale: 4 * f.k, center: [uv.u, uv.v],
        offSurface: (p) => {
            const q = unplace(f, p);
            return (Math.abs(q.z - q.x * q.y) / Math.sqrt(1 + q.x * q.x + q.y * q.y)) * f.k;
        },
    };
}

/**
 * A general twisted quad (no symmetry).
 * @internal
 */
export function twistedQuad(f: Frame): GWall {
    const { mesh, host } = quad(f, [
        new Vector3(0, 0, 0), new Vector3(4, 0, 0), new Vector3(4.5, 3.2, 1.6), new Vector3(-0.4, 3.6, -0.7),
    ]);
    return { name: `twisted quad (${f.name})`, frame: f, mesh, host, scale: 4.5 * f.k, center: [0.5, 0.5] };
}

/**
 * A closed solid whose wall is a ruled band between two circles in planes
 * that are NOT parallel: a monogon cylinder (radius `R`, height `H`,
 * local) with its top circle tilted by `tiltDeg` about a diameter. The
 * wall does not unroll; the caps stay flat discs.
 * @internal
 */
export function tiltedBand(f: Frame, R = 5, H = 8, tiltDeg = 20): GWall {
    const center = place(f, new Vector3());
    const axis = new Vector3(0, 0, 1).applyQuaternion(f.rot);
    const { mesh, wall } = buildMonogonSolid({ center, axis, radius: R * f.k, height: H * f.k });
    if (!hasRails(wall.surface)) throw new Error('tiltedBand: no rails');
    const e1 = perpendicular(axis);
    const q = new Quaternion().setFromAxisAngle(e1, (tiltDeg * Math.PI) / 180);
    let tilted = false;
    for (const rail of [wall.surface.railA, wall.surface.railB]) {
        const c = rail.curve;
        if (c.type !== 'arc' || c.center.distanceTo(center) < 0.5 * H * f.k) continue;
        const pivot = c.center.clone();
        setEdgeCurve(rail, { ...c, normal: c.normal.clone().applyQuaternion(q), refAxis: c.refAxis.clone().applyQuaternion(q) });
        rail.vertex.position.copy(rail.vertex.position.clone().sub(pivot).applyQuaternion(q).add(pivot));
        tilted = true;
    }
    if (!tilted) throw new Error('tiltedBand: no top rail');
    return { name: `band between tilted circles (${f.name})`, frame: f, mesh, host: wall, scale: Math.max(R, H) * f.k, center: [0.3, 0.5] };
}

/**
 * A ruled sheet lofted between two cubic Bézier rails that are not
 * coplanar and twist against each other: it fails the torsal screen, and
 * its rails are read by the finite-difference jets (the looser
 * certificate, `TOLERANCES.geodesicRingSampledRel`).
 * @internal
 */
export function bezierSheet(f: Frame): GWall {
    const mesh = new HalfEdgeMesh();
    const P = (x: number, y: number, z: number) => place(f, new Vector3(x, y, z));
    const a = [P(0, 0, 0), P(1.3, 0.4, 0.2), P(2.7, -0.3, -0.1), P(4, 0, 0)];
    const b = [P(0, 3, 1.2), P(1.4, 3.3, 0.1), P(2.6, 2.8, -0.6), P(4, 3, -1.4)];
    const a0 = mesh.addVertex(a[0].clone()), a1 = mesh.addVertex(a[3].clone());
    const b0 = mesh.addVertex(b[0].clone()), b1 = mesh.addVertex(b[3].clone());
    const hA = mesh.makeBezierEdge(a0, a1, { type: 'bezier-cubic', controls: a.map((p) => p.clone()) as [Vector3, Vector3, Vector3, Vector3] });
    const hB = mesh.makeBezierEdge(b0, b1, { type: 'bezier-cubic', controls: b.map((p) => p.clone()) as [Vector3, Vector3, Vector3, Vector3] });
    const host = mesh.loftBetweenEdges(hA, hB.twin!);
    if (!host || !hasRails(host.surface)) throw new Error('bezierSheet: no rail face');
    return { name: `Bézier-railed sheet (${f.name})`, frame: f, mesh, host, scale: 5 * f.k, center: [0.5, 0.5] };
}

/**
 * `S(u, v)` in the SurfaceTrim chart, read through the kernel's rail
 * sampler (not the geodesic evaluator).
 * @internal
 */
export function chartPoint(host: Face, u: number, v: number): Vector3 {
    if (!hasRails(host.surface)) throw new Error('chartPoint: not a rail host');
    const { railA, railB } = host.surface;
    const closed = railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex;
    const w = closed ? u - Math.floor(u) : u;
    const [a] = sampleHalfEdgeAtParameters(railA, [w]);
    const [b] = sampleHalfEdgeAtParameters(railB, [1 - w]);
    return a.multiplyScalar(1 - v).addScaledVector(b, v);
}

/**
 * `S_u`, `S_v` by central differences of {@link chartPoint}.
 * @internal
 */
export function chartPartials(host: Face, u: number, v: number, h = 1 / (1 << 20)): { su: Vector3; sv: Vector3 } {
    return {
        su: chartPoint(host, u + h, v).sub(chartPoint(host, u - h, v)).divideScalar(2 * h),
        sv: chartPoint(host, u, v + h).sub(chartPoint(host, u, v - h)).divideScalar(2 * h),
    };
}

/**
 * The geodesic distance between two chart points, measured WITHOUT the
 * exponential map: the `M`-segment path that minimizes the discrete
 * energy `Σ|S(x_{i+1}) − S(x_i)|²` with its ends fixed (Gauss–Newton on
 * the interior nodes, a block-tridiagonal solve per step), whose length
 * converges to the distance as `O(1/M²)`; one Richardson step between `M`
 * and `2M` removes that term.
 * @internal
 */
export function discreteGeodesicDistance(host: Face, a: readonly [number, number], b: readonly [number, number], M = 48): number {
    const L1 = minimizedLength(host, a, b, M);
    const L2 = minimizedLength(host, a, b, 2 * M);
    return (4 * L2 - L1) / 3;
}

function minimizedLength(host: Face, a: readonly [number, number], b: readonly [number, number], M: number): number {
    const xs: Array<[number, number]> = [];
    for (let i = 0; i <= M; i++) xs.push([a[0] + ((b[0] - a[0]) * i) / M, a[1] + ((b[1] - a[1]) * i) / M]);
    const S = xs.map(([u, v]) => chartPoint(host, u, v));
    for (let it = 0; it < 60; it++) {
        const J = xs.map(([u, v]) => chartPartials(host, u, v));
        // Interior nodes 1..M−1: gradient g_i, blocks D_i (diag), O_i (i, i+1).
        const n = M - 1;
        const D: number[][] = [], O: number[][] = [], g: number[][] = [];
        for (let i = 1; i <= n; i++) {
            const r = S[i].clone().multiplyScalar(2).sub(S[i - 1]).sub(S[i + 1]);
            const { su, sv } = J[i];
            g.push([2 * su.dot(r), 2 * sv.dot(r)]);
            D.push([4 * su.dot(su), 4 * su.dot(sv), 4 * sv.dot(sv)]);
            if (i < n) {
                const n2 = J[i + 1];
                // −2·J_iᵀ J_{i+1}, as [[uu, uv], [vu, vv]].
                O.push([-2 * su.dot(n2.su), -2 * su.dot(n2.sv), -2 * sv.dot(n2.su), -2 * sv.dot(n2.sv)]);
            }
        }
        const dx = solveBlockTridiagonal(D, O, g.map(([x, y]) => [-x, -y]));
        let step = 0;
        for (let i = 1; i <= n; i++) {
            xs[i][0] += dx[i - 1][0];
            xs[i][1] += dx[i - 1][1];
            step = Math.max(step, Math.abs(dx[i - 1][0]), Math.abs(dx[i - 1][1]));
            S[i] = chartPoint(host, xs[i][0], xs[i][1]);
        }
        if (step <= 8 * Number.EPSILON) break;
    }
    let L = 0;
    for (let i = 0; i < M; i++) L += S[i + 1].distanceTo(S[i]);
    return L;
}

/** Symmetric block-tridiagonal solve (2×2 blocks): diag `D` as [a, b, d], upper `O` as [p, q, r, s]. */
function solveBlockTridiagonal(D: number[][], O: number[][], rhs: number[][]): number[][] {
    const n = D.length;
    type M2 = [number, number, number, number];
    const inv = (m: M2): M2 => {
        const det = m[0] * m[3] - m[1] * m[2];
        return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det];
    };
    const mul = (m: M2, k: M2): M2 => [
        m[0] * k[0] + m[1] * k[2], m[0] * k[1] + m[1] * k[3],
        m[2] * k[0] + m[3] * k[2], m[2] * k[1] + m[3] * k[3],
    ];
    const mv = (m: M2, x: number[]): number[] => [m[0] * x[0] + m[1] * x[1], m[2] * x[0] + m[3] * x[1]];
    const T = (m: M2): M2 => [m[0], m[2], m[1], m[3]];
    const diag: M2[] = D.map((d) => [d[0], d[1], d[1], d[2]]);
    const up: M2[] = O.map((o) => [o[0], o[1], o[2], o[3]]);
    const cp: M2[] = [];
    const dp: number[][] = [];
    for (let i = 0; i < n; i++) {
        let m = diag[i];
        let r = rhs[i];
        if (i > 0) {
            const low = T(up[i - 1]);
            const lc = mul(low, cp[i - 1]);
            m = [m[0] - lc[0], m[1] - lc[1], m[2] - lc[2], m[3] - lc[3]];
            const ld = mv(low, dp[i - 1]);
            r = [r[0] - ld[0], r[1] - ld[1]];
        }
        const mi = inv(m);
        if (i < n - 1) cp.push(mul(mi, up[i]));
        dp.push(mv(mi, r));
    }
    const x: number[][] = new Array(n);
    x[n - 1] = dp[n - 1];
    for (let i = n - 2; i >= 0; i--) {
        const c = mv(cp[i], x[i + 1]);
        x[i] = [dp[i][0] - c[0], dp[i][1] - c[1]];
    }
    return x;
}

/**
 * The surface area enclosed by a ring, by quadrature independent of the
 * evaluator's own geometry: the ring's `(u, v)` at `n` uniform polar
 * angles (from the evaluator), the region swept as `c + s·w(θ)`
 * (`s ∈ [0, 1]`, star-shaped about the center), the area element
 * `√(EG − F²)` from central differences of the chart, `w′(θ)` by an
 * 8th-order periodic difference, trapezoid in `θ` (spectral for a smooth
 * periodic integrand) and 8-point Gauss–Legendre in `s`.
 * @internal
 */
export function enclosedArea(host: Face, c: readonly [number, number], ringUV: ReadonlyArray<[number, number]>): number {
    const n = ringUV.length;
    const w = ringUV.map(([u, v]) => [u - c[0], v - c[1]]);
    const coef = [4 / 5, -1 / 5, 4 / 105, -1 / 280];
    const dth = (2 * Math.PI) / n;
    const dw = w.map((_, i) => {
        let du = 0, dv = 0;
        for (let k = 1; k <= 4; k++) {
            const p = w[(i + k) % n], m = w[(i - k + n) % n];
            du += coef[k - 1] * (p[0] - m[0]);
            dv += coef[k - 1] * (p[1] - m[1]);
        }
        return [du / dth, dv / dth];
    });
    const gx = [-0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498,
        0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363];
    const gw = [0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.3626837833783620,
        0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];
    let total = 0;
    for (let i = 0; i < n; i++) {
        const cross = w[i][0] * dw[i][1] - w[i][1] * dw[i][0];
        let inner = 0;
        for (let k = 0; k < 8; k++) {
            const s = 0.5 * (gx[k] + 1);
            const { su, sv } = chartPartials(host, c[0] + s * w[i][0], c[1] + s * w[i][1]);
            const det = su.lengthSq() * sv.lengthSq() - su.dot(sv) ** 2;
            inner += 0.5 * gw[k] * Math.sqrt(det) * s;
        }
        total += dth * inner * cross;
    }
    return Math.abs(total);
}

/**
 * The unit FRONT normal `(S_u × S_v)/|…|` of the chart at `(u, v)`, by
 * central differences of {@link chartPoint} (never the evaluator's jets).
 * @internal
 */
export function chartNormal(host: Face, u: number, v: number, h = 1 / (1 << 14)): Vector3 {
    const { su, sv } = chartPartials(host, u, v, h);
    return su.cross(sv).normalize();
}

/**
 * The foot of `p` on the wall: the chart point nearest `p`, by Newton on
 * `|S(u, v) − p|²` (second derivatives by central differences of
 * {@link chartPoint}) from the kernel's own inverse as the first guess.
 * `null` when it does not settle.
 * @internal
 */
export function footOnWall(host: Face, p: Vector3): { u: number; v: number; point: Vector3 } | null {
    const g = projectPointToRuledUV(p, host);
    if (!g) return null;
    let u = g.u, v = g.v;
    const h = 1 / (1 << 12);
    for (let it = 0; it < 60; it++) {
        const S = chartPoint(host, u, v);
        const { su, sv } = chartPartials(host, u, v);
        const suu = chartPoint(host, u + h, v).add(chartPoint(host, u - h, v)).addScaledVector(S, -2).divideScalar(h * h);
        const suv = chartPoint(host, u + h, v + h).sub(chartPoint(host, u + h, v - h))
            .sub(chartPoint(host, u - h, v + h)).add(chartPoint(host, u - h, v - h)).divideScalar(4 * h * h);
        const r = S.clone().sub(p);
        const g1 = r.dot(su), g2 = r.dot(sv);
        const a = su.dot(su) + r.dot(suu), b = su.dot(sv) + r.dot(suv), c = sv.dot(sv);
        const det = a * c - b * b;
        if (!(Math.abs(det) > 0)) return null;
        const du = -(c * g1 - b * g2) / det;
        const dv = -(a * g2 - b * g1) / det;
        u += du;
        v += dv;
        if (Math.abs(du) + Math.abs(dv) < 2 ** -50) break;
    }
    return { u, v, point: chartPoint(host, u, v) };
}

/**
 * The area the ring `ringUV` encloses on the OFFSET surface `S + d·n̂`, by
 * the same quadrature as {@link enclosedArea} with the area element of the
 * lifted chart taken by central differences of `S + d·n̂` ({@link
 * chartNormal}) — no curvature formula, no evaluator.
 * @internal
 */
export function enclosedLiftedArea(host: Face, c: readonly [number, number], ringUV: ReadonlyArray<[number, number]>, d: number): number {
    const L = (u: number, v: number) => chartPoint(host, u, v).addScaledVector(chartNormal(host, u, v), d);
    const h = 1 / (1 << 11);
    const n = ringUV.length;
    const w = ringUV.map(([u, v]) => [u - c[0], v - c[1]]);
    const coef = [4 / 5, -1 / 5, 4 / 105, -1 / 280];
    const dth = (2 * Math.PI) / n;
    const dw = w.map((_, i) => {
        let du = 0, dv = 0;
        for (let k = 1; k <= 4; k++) {
            const p = w[(i + k) % n], m = w[(i - k + n) % n];
            du += coef[k - 1] * (p[0] - m[0]);
            dv += coef[k - 1] * (p[1] - m[1]);
        }
        return [du / dth, dv / dth];
    });
    const gx = [-0.9602898564975363, -0.7966664774136267, -0.5255324099163290, -0.1834346424956498,
        0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363];
    const gw = [0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.3626837833783620,
        0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];
    let total = 0;
    for (let i = 0; i < n; i++) {
        const cross = w[i][0] * dw[i][1] - w[i][1] * dw[i][0];
        let inner = 0;
        for (let k = 0; k < 8; k++) {
            const s = 0.5 * (gx[k] + 1);
            const u = c[0] + s * w[i][0], v = c[1] + s * w[i][1];
            const lu = L(u + h, v).sub(L(u - h, v)).divideScalar(2 * h);
            const lv = L(u, v + h).sub(L(u, v - h)).divideScalar(2 * h);
            inner += 0.5 * gw[k] * lu.cross(lv).length() * s;
        }
        total += dth * inner * cross;
    }
    return Math.abs(total);
}

/**
 * A closed box `[0, 4] × [0, 4] × [0, 3]` (local) with the top corner over
 * `(4, 4)` raised to `z = 4.5`: its top is a twisted quad (a wall that does
 * not unroll) on a closed solid, so a circle on it can be drilled through
 * to the floor. `center` is the top's middle.
 * @internal
 */
export function twistedTopBox(f: Frame): GWall {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 3) });
    for (const v of mesh.vertices.values()) {
        if (v.position.equals(new Vector3(4, 4, 3))) v.position.z = 4.5;
    }
    for (const v of mesh.vertices.values()) v.position.copy(place(f, v.position));
    const raised = place(f, new Vector3(4, 4, 4.5));
    const top = [...mesh.faces.values()].find((x) => mesh.getFaceVertices(x).some((q) => q.position.distanceTo(raised) < 2 ** -30 * f.k)
        && mesh.getFaceVertices(x).every((q) => unplace(f, q.position).z > 2));
    if (!top || !hasRails(top.surface)) throw new Error('twistedTopBox: no twisted top');
    const uv = projectPointToRuledUV(place(f, new Vector3(2, 2, 3.375)), top);
    if (!uv) throw new Error('twistedTopBox: center not on the top');
    return { name: `box with a twisted top (${f.name})`, frame: f, mesh, host: top, scale: 4.5 * f.k, center: [uv.u, uv.v] };
}
