/**
 * The exact panel split of a rail-pair face (ADR-011): the mesh-level core under the scene's Panelize Grid / Brick /
 * Custom assemblies, with nothing in it that knows about the scene.
 *
 * A rail-pair face is the surface ruled between two rails,
 *
 *   S(u, v) = (1 − v)·A(u) + v·B(u),
 *
 * `u` each rail's own parameter (a `ruled` quad, a `developable-bezier`
 * patch) or each chain's normalized arc length (a `ruled-chain`). The
 * panel over `[u0, u1] × [v0, v1]` is the surface ruled between the two
 * iso-`v` curves `C_v(u) = (1 − v)·A(u) + v·B(u)` restricted to
 * `[u0, u1]`, so it is the same surface whenever both curves are written
 * exactly in the edge vocabulary, in a parameter linear in `u`:
 *
 * - **On a rail** (`v = 0` or `1`) the curve is a piece of the rail: an arc
 *   or ellipse keeps its center and turns through part of its sweep, a
 *   Bézier of any kind is cut by de Casteljau.
 * - **Between the rails** the curve is the blend. Two Béziers blend to a
 *   Bézier (raised to a common degree; two rational ones with weights that
 *   are not proportional to the rational Bézier of their summed degree). Two
 *   conics (arc or ellipse) through the same angle blend to an ellipse,
 *   written back as an arc when round (ADR-107 D5): a cylinder's and a
 *   cone's iso-lines are arcs. A conic and a Bézier, or two conics through
 *   different angles, have a blend outside the vocabulary: that panel is
 *   refused (`iso-curve-not-exact`), never faceted.
 * - **A ruled chain** is straight everywhere; its iso-`v` chain is exact
 *   when its own normalized arc length still runs linearly in `u` across
 *   the panel (always on a rail, and on any panel that spans no
 *   breakpoint).
 *
 * A panel keeps its parent's face kind: a `ruled` quad's panels are
 * `ruled` quads, a `developable-bezier` patch's panels are
 * `developable-bezier` when their rails pass the Lang–Röschel check (else
 * `ruled` on the same cubic rails), and a `ruled-chain` face's panels are
 * `ruled-chain` faces (a `ruled` quad when the panel has four corners).
 * Each panel is wound as its parent is.
 *
 * {@link panelBreakpoints} places panel boundaries by parameter or by arc
 * length along any iso-`v` curve.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { LINE_CURVE, type EdgeCurve, type EllipseCurve } from './EdgeCurve';
import type { FaceSurface } from './FaceSurface';
import { faceOnWireLoop, wireLoopEnclosesNoArea } from './WireLoopFace';
import { ruledChainRails, type RuledChainRails } from './RuledChain';
import { isEllipseCollapsed, normalizeConic } from '../math/EllipseMath';
import { isLangRoschelDevelopable } from '../math/BezierMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON, PARAM_RESOLUTION, UNIT_ZERO } from '../math/tolerances/basis';
import * as libm from '../math/fdlibm';

// ─── Refusals ────────────────────────────────────────────────────

/**
 * A panel split the kernel refuses, with a stable `reason`:
 * `not-ruled`, `not-a-quad`, `has-holes`, `rail-kind-unsupported`,
 * `stale-surface`, `invalid-cell`, `iso-curve-not-exact`,
 * `degenerate-panel` (a panel too thin to enclose an area, as on a sliver
 * an Offset inset leaves).
 * @internal
 */
export class PanelSplitRefusal extends Error {
    readonly reason: string;
    constructor(reason: string, message: string) {
        super(message);
        this.name = 'PanelSplitRefusal';
        this.reason = reason;
    }
}

// ─── Rail forms ──────────────────────────────────────────────────

/**
 * The panel's face on the wires through `corners`, or `degenerate-panel`
 * when they enclose no area (the cell of a sliver face, a band an Offset
 * inset leaves a hair wide): a refusal about the operand, not a fault.
 */
function panelFaceOn(mesh: HalfEdgeMesh, corners: readonly Vertex[], label: string): Face {
    const loop = corners.map((c, i) => mesh.findHalfEdge(c, corners[(i + 1) % corners.length]));
    if (loop.every((h): h is HalfEdge => h !== null && h !== undefined) && wireLoopEnclosesNoArea(loop)) {
        throw new PanelSplitRefusal('degenerate-panel',
            /* internal */ 'the panel encloses no area; the face is too thin to panelize at this count');
    }
    return faceOnWireLoop(mesh, corners, label);
}


/**
 * A rail as a function of the face's `u`: a (rational) Bézier in
 * homogeneous control points `[x·w, y·w, z·w, w]`, or a conic
 * `C + cos θ·U + sin θ·V`, `θ = θ0 + u·sweep`.
 * @internal
 */
export type RailForm =
    | { kind: 'bezier'; h: readonly (readonly number[])[] }
    | { kind: 'conic'; c: Vector3; U: Vector3; V: Vector3; th0: number; sweep: number };

/** The two rails of a `ruled` / `developable-bezier` face, by `u`. */
interface RailPairParent {
    kind: 'ruled' | 'developable-bezier';
    a: RailForm;
    b: RailForm;
}

/** A `ruled-chain` face's two chains. */
interface ChainParent {
    kind: 'ruled-chain';
    rails: RuledChainRails;
}

/**
 * A face the panel split can cut, read off its boundary once.
 * @internal
 */
export type PanelParent = RailPairParent | ChainParent;

/**
 * One panel: its parameter rectangle on the parent.
 * @internal
 */
export interface PanelCell {
    u0: number;
    u1: number;
    v0: number;
    v1: number;
}

function hom(p: Vector3, w = 1): number[] {
    return [p.x * w, p.y * w, p.z * w, w];
}

/**
 * The rail `he` as a function of the face's `u`, running from `he`'s
 * origin when `fromOrigin`, else from its destination. `null` for a curve
 * kind the split cannot cut (a trim or an intersection chart).
 */
function railFormOf(he: HalfEdge, fromOrigin: boolean): RailForm | null {
    const origin = he.twin?.vertex.position;
    const dest = he.vertex.position;
    if (!origin) return null;
    const start = fromOrigin ? origin : dest;
    const end = fromOrigin ? dest : origin;
    const c = he.curve;
    if (c.type === 'line') return { kind: 'bezier', h: [hom(start), hom(end)] };
    if (c.type === 'arc' || c.type === 'ellipse') {
        const conic = c.type === 'arc' ? arcAsConic(c) : { c: c.center.clone(), U: c.axisU.clone(), V: c.axisV.clone(), th0: c.startAngle, sweep: c.sweepAngle };
        const at0 = conicPoint(conic, 0);
        const forward = at0.distanceToSquared(start) <= at0.distanceToSquared(end);
        return forward
            ? { kind: 'conic', ...conic }
            : { kind: 'conic', ...conic, th0: conic.th0 + conic.sweep, sweep: -conic.sweep };
    }
    if (c.type === 'bezier-cubic' || c.type === 'bezier-general' || c.type === 'rational-bezier-cubic' || c.type === 'rational-bezier-general') {
        const w = 'weights' in c ? c.weights : null;
        const h = c.controls.map((p, i) => hom(p, w ? w[i] : 1));
        const forward = c.controls[0].distanceToSquared(start) <= c.controls[0].distanceToSquared(end);
        return { kind: 'bezier', h: forward ? h : h.slice().reverse() };
    }
    return null;
}

function arcAsConic(a: { center: Vector3; normal: Vector3; refAxis: Vector3; radius: number; startAngle: number; sweepAngle: number }) {
    const bin = new Vector3().crossVectors(a.normal, a.refAxis);
    return {
        c: a.center.clone(),
        U: a.refAxis.clone().multiplyScalar(a.radius),
        V: bin.multiplyScalar(a.radius),
        th0: a.startAngle,
        sweep: a.sweepAngle,
    };
}

function conicPoint(k: { c: Vector3; U: Vector3; V: Vector3; th0: number; sweep: number }, u: number, out = new Vector3()): Vector3 {
    const th = k.th0 + u * k.sweep;
    return out.copy(k.c).addScaledVector(k.U, libm.cos(th)).addScaledVector(k.V, libm.sin(th));
}

/** Homogeneous de Casteljau at `t`: the point and the two halves' controls. */
function deCasteljau(h: readonly (readonly number[])[], t: number): { left: number[][]; right: number[][] } {
    let row = h.map((p) => p.slice());
    const left: number[][] = [row[0].slice()];
    const right: number[][] = [row[row.length - 1].slice()];
    while (row.length > 1) {
        const next: number[][] = [];
        for (let i = 0; i + 1 < row.length; i++) next.push(row[i].map((x, k) => (1 - t) * x + t * row[i + 1][k]));
        row = next;
        left.push(row[0].slice());
        right.push(row[row.length - 1].slice());
    }
    return { left, right: right.reverse() };
}

function binomial(n: number, k: number): number {
    if (k < 0 || k > n) return 0;
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
    return r;
}

/** Raise a Bézier from degree `n` to `m ≥ n`. */
function elevate(h: readonly (readonly number[])[], m: number): number[][] {
    const n = h.length - 1;
    if (m === n) return h.map((p) => p.slice());
    const out: number[][] = [];
    for (let i = 0; i <= m; i++) {
        const q = [0, 0, 0, 0];
        for (let j = Math.max(0, i - (m - n)); j <= Math.min(n, i); j++) {
            const f = (binomial(n, j) * binomial(m - n, i - j)) / binomial(m, i);
            for (let k = 0; k < 4; k++) q[k] += f * h[j][k];
        }
        out.push(q);
    }
    return out;
}

/** The product of a vector-valued and a scalar Bernstein polynomial. */
function bernsteinProduct(p: readonly (readonly number[])[], dims: number, w: readonly number[]): number[][] {
    const n = p.length - 1;
    const m = w.length - 1;
    const out: number[][] = [];
    for (let k = 0; k <= n + m; k++) out.push(new Array(dims).fill(0));
    for (let i = 0; i <= n; i++) {
        for (let j = 0; j <= m; j++) {
            const f = (binomial(n, i) * binomial(m, j)) / binomial(n + m, i + j);
            for (let d = 0; d < dims; d++) out[i + j][d] += f * p[i][d] * w[j];
        }
    }
    return out;
}

/** `w_b = λ·w_a` term by term (relative to the larger weight), or `null`. */
function weightRatio(a: readonly (readonly number[])[], b: readonly (readonly number[])[]): number | null {
    const lambda = b[0][3] / a[0][3];
    const scale = Math.max(...a.map((p) => Math.abs(p[3])), ...b.map((p) => Math.abs(p[3])));
    for (let i = 0; i < a.length; i++) {
        if (Math.abs(b[i][3] - lambda * a[i][3]) > UNIT_ZERO * scale) return null;
    }
    return lambda;
}

/** The form over `[u0, u1]`, reparameterized to `[0, 1]`. */
function restrictForm(f: RailForm, u0: number, u1: number): RailForm {
    if (f.kind === 'conic') return { ...f, th0: f.th0 + u0 * f.sweep, sweep: (u1 - u0) * f.sweep };
    let h: readonly (readonly number[])[] = f.h;
    if (u1 < 1) h = deCasteljau(h, u1).left;
    if (u0 > 0) h = deCasteljau(h, u0 / u1).right;
    return { kind: 'bezier', h };
}

/**
 * The iso-`v` form `(1 − v)·A + v·B` in the same `u`, or `null` when it is
 * not in the vocabulary.
 */
function blendForms(a: RailForm, b: RailForm, v: number): RailForm | null {
    if (v === 0) return a;
    if (v === 1) return b;
    if (a.kind === 'bezier' && b.kind === 'bezier') {
        const m = Math.max(a.h.length, b.h.length) - 1;
        const ea = elevate(a.h, m);
        const eb = elevate(b.h, m);
        const lambda = weightRatio(ea, eb);
        if (lambda !== null) {
            // Common denominator w_a: (1 − v)·N_a + (v / λ)·N_b over w_a.
            return {
                kind: 'bezier',
                h: ea.map((p, i) => [0, 1, 2].map((k) => (1 - v) * p[k] + (v / lambda) * eb[i][k]).concat(p[3])),
            };
        }
        // [(1 − v)·N_a·w_b + v·N_b·w_a] / (w_a·w_b), degree n_a + n_b.
        const wa = a.h.map((p) => p[3]);
        const wb = b.h.map((p) => p[3]);
        const na = bernsteinProduct(a.h, 3, wb);
        const nb = bernsteinProduct(b.h, 3, wa);
        const w = bernsteinProduct(a.h.map((p) => [p[3]]), 1, wb);
        return { kind: 'bezier', h: na.map((p, i) => [0, 1, 2].map((k) => (1 - v) * p[k] + v * nb[i][k]).concat(w[i][0])) };
    }
    if (a.kind === 'conic' && b.kind === 'conic') {
        // θ_B = θ0_B + u·s_B = c + k·θ, θ = θ0_A + u·s_A, k = s_B / s_A = ±1.
        const k = b.sweep / a.sweep;
        if (!(Math.abs(Math.abs(k) - 1) <= UNIT_ZERO)) return null;
        const sign = Math.sign(k);
        const c = b.th0 - sign * a.th0;
        const Ub = b.U.clone().multiplyScalar(libm.cos(c)).addScaledVector(b.V, libm.sin(c));
        const Vb = b.U.clone().multiplyScalar(-sign * libm.sin(c)).addScaledVector(b.V, sign * libm.cos(c));
        return {
            kind: 'conic',
            c: a.c.clone().multiplyScalar(1 - v).addScaledVector(b.c, v),
            U: a.U.clone().multiplyScalar(1 - v).addScaledVector(Ub, v),
            V: a.V.clone().multiplyScalar(1 - v).addScaledVector(Vb, v),
            th0: a.th0,
            sweep: a.sweep,
        };
    }
    return null;
}

/** The edge curve of a form running `u = 0 → 1`, or `null` (a collapsed conic). */
function curveOfForm(f: RailForm): EdgeCurve | null {
    if (f.kind === 'conic') {
        const e: EllipseCurve = { type: 'ellipse', center: f.c.clone(), axisU: f.U.clone(), axisV: f.V.clone(), startAngle: f.th0, sweepAngle: f.sweep };
        return isEllipseCollapsed(e) ? null : normalizeConic(e);
    }
    const n = f.h.length - 1;
    const w = f.h.map((p) => p[3]);
    const pts = f.h.map((p) => new Vector3(p[0] / p[3], p[1] / p[3], p[2] / p[3]));
    const wMax = Math.max(...w.map(Math.abs));
    const rational = w.some((x) => Math.abs(x - w[0]) > UNIT_ZERO * wMax);
    if (!rational) {
        if (n === 1) return LINE_CURVE;
        if (n === 3) return { type: 'bezier-cubic', controls: [pts[0], pts[1], pts[2], pts[3]] };
        return { type: 'bezier-general', controls: pts };
    }
    const wn = w.map((x) => x / w[0]);
    if (n === 3) return { type: 'rational-bezier-cubic', controls: [pts[0], pts[1], pts[2], pts[3]], weights: [wn[0], wn[1], wn[2], wn[3]] };
    return { type: 'rational-bezier-general', controls: pts, weights: wn };
}

function formPoint(f: RailForm, u: number, out = new Vector3()): Vector3 {
    if (f.kind === 'conic') return conicPoint(f, u, out);
    const p = deCasteljauPoint(f.h, u);
    return out.set(p[0] / p[3], p[1] / p[3], p[2] / p[3]);
}

function deCasteljauPoint(h: readonly (readonly number[])[], t: number): number[] {
    let row = h.map((p) => p.slice());
    while (row.length > 1) {
        const next: number[][] = [];
        for (let i = 0; i + 1 < row.length; i++) next.push(row[i].map((x, k) => (1 - t) * x + t * row[i + 1][k]));
        row = next;
    }
    return row[0];
}

/** `dF/du`. */
function formDerivative(f: RailForm, u: number, out = new Vector3()): Vector3 {
    if (f.kind === 'conic') {
        const th = f.th0 + u * f.sweep;
        return out.copy(f.U).multiplyScalar(-libm.sin(th) * f.sweep).addScaledVector(f.V, libm.cos(th) * f.sweep);
    }
    const n = f.h.length - 1;
    const N = deCasteljauPoint(f.h, u);
    const diff = f.h.slice(1).map((p, i) => p.map((x, k) => n * (x - f.h[i][k])));
    const D = deCasteljauPoint(diff, u);
    const w = N[3];
    return out.set(
        (D[0] * w - N[0] * D[3]) / (w * w),
        (D[1] * w - N[1] * D[3]) / (w * w),
        (D[2] * w - N[2] * D[3]) / (w * w),
    );
}

// ─── The parent ──────────────────────────────────────────────────

/**
 * Read `face` as a panel parent: a `ruled` quad, a `developable-bezier`
 * patch or a `ruled-chain` face, with no holes. Throws
 * {@link PanelSplitRefusal} for anything else.
 * @internal
 */
export function panelParentOf(mesh: HalfEdgeMesh, face: Face): PanelParent {
    const s = face.surface;
    if (s.kind !== 'ruled' && s.kind !== 'developable-bezier' && s.kind !== 'ruled-chain') {
        throw new PanelSplitRefusal('not-ruled',
            /* internal */ `face ${face.id} is not a ruled surface (kind='${s.kind}'). Panelization requires a ruled quad, ` +
            `a developable Bézier patch or a ruled chain; planar faces are not yet supported ` +
            `(future work will allow promoting planar quads to ruled with an explicit grain direction).`);
    }
    const outer = mesh.getFaceHalfEdges(face, 'outer');
    if (s.kind !== 'ruled-chain' && outer.length !== 4) {
        throw new PanelSplitRefusal('not-a-quad', /* internal */ `face ${face.id} outer loop has ${outer.length} half-edges, expected 4`);
    }
    if (face.innerLoops.length !== 0) {
        throw new PanelSplitRefusal('has-holes',
            /* internal */ `face ${face.id} has ${face.innerLoops.length} inner loop(s); panelization of faces with holes is out of scope`);
    }
    if (s.kind === 'ruled-chain') {
        const rails = ruledChainRails(mesh, face, s);
        if (!rails) throw new PanelSplitRefusal('stale-surface', /* internal */ `face ${face.id}: its ruled-chain rulings no longer fit its loop`);
        return { kind: 'ruled-chain', rails };
    }
    if (s.railA.face !== face || s.railB.face !== face) {
        throw new PanelSplitRefusal('stale-surface', /* internal */ `face ${face.id}: its rails are not on its loop`);
    }
    // Rail A walks u = 0 → 1 from its origin; rail B walks u = 1 → 0.
    const a = railFormOf(s.railA, true);
    const b = railFormOf(s.railB, false);
    if (!a || !b) {
        throw new PanelSplitRefusal('rail-kind-unsupported',
            /* internal */ `face ${face.id}: a rail is a ${!a ? s.railA.curve.type : s.railB.curve.type}, which the panel split cannot cut`);
    }
    return { kind: s.kind, a, b };
}

/**
 * `S(u, v)` of the parent.
 * @internal
 */
export function panelParentPoint(parent: PanelParent, u: number, v: number, out = new Vector3()): Vector3 {
    if (parent.kind === 'ruled-chain') {
        const r = parent.rails;
        const pa = chainAt(r.a, r.ta, u);
        const pb = chainAt(r.b, r.tb, u);
        return out.lerpVectors(pa, pb, v);
    }
    const pa = formPoint(parent.a, u);
    const pb = formPoint(parent.b, u);
    return out.lerpVectors(pa, pb, v);
}

function chainAt(points: readonly Vector3[], t: readonly number[], u: number): Vector3 {
    if (u <= 0) return points[0].clone();
    if (u >= 1) return points[points.length - 1].clone();
    let k = 1;
    while (k < t.length - 1 && t[k] < u) k++;
    const span = t[k] - t[k - 1];
    const w = span > 0 ? (u - t[k - 1]) / span : 0;
    return new Vector3().lerpVectors(points[k - 1], points[k], w);
}

/**
 * The iso-`v` curve of a `ruled` / `developable-bezier` parent over
 * `[u0, u1]`, running `u0 → u1`, or `null` when it is not in the edge
 * vocabulary.
 * @internal
 */
export function panelIsoCurve(parent: PanelParent, v: number, u0: number, u1: number): EdgeCurve | null {
    if (parent.kind === 'ruled-chain') return null;
    const f = blendForms(parent.a, parent.b, v);
    return f ? curveOfForm(restrictForm(f, u0, u1)) : null;
}

// ─── Breakpoints ─────────────────────────────────────────────────

/**
 * How panel boundaries along `u` are placed: at the given fractions of
 * the parameter, or of the arc length of the iso-`v` curve at `alongV`
 * (`0` rail A, `1` rail B).
 * @internal
 */
export type PanelSpacing = { by: 'parameter' } | { by: 'arc-length'; alongV: number };

/** Sixteen-point Gauss–Legendre nodes and weights on `[0, 1]`. */
const GL = ((): { x: number[]; w: number[] } => {
    const n = 16;
    const x: number[] = [];
    const w: number[] = [];
    for (let i = 1; i <= n; i++) {
        let z = libm.cos((Math.PI * (i - 0.25)) / (n + 0.5));
        let dp = 0;
        for (let it = 0; it < 100; it++) {
            let p0 = 1, p1 = 0;
            for (let j = 1; j <= n; j++) {
                const p2 = p1;
                p1 = p0;
                p0 = ((2 * j - 1) * z * p1 - (j - 1) * p2) / j;
            }
            dp = (n * (z * p0 - p1)) / (z * z - 1);
            const dz = p0 / dp;
            z -= dz;
            if (Math.abs(dz) <= FLOAT64_EPSILON) break;
        }
        x.push((1 - z) / 2);
        w.push(1 / ((1 - z * z) * dp * dp));
    }
    return { x, w };
})();

/** Sub-intervals per smooth span of the arc-length quadrature. */
const ARC_LENGTH_SPANS = 64;

/** `|dC_v/du|` at `u`, and the parameters where it may jump. */
function speedOf(parent: PanelParent, v: number): { speed: (u: number) => number; breaks: number[] } {
    if (parent.kind === 'ruled-chain') {
        const r = parent.rails;
        const breaks = unionBreaks(r.ta, r.tb);
        const slope = (pts: readonly Vector3[], t: readonly number[], u: number): Vector3 => {
            let k = 1;
            while (k < t.length - 1 && t[k] < u) k++;
            return new Vector3().subVectors(pts[k], pts[k - 1]).divideScalar(t[k] - t[k - 1]);
        };
        return {
            speed: (u) => slope(r.a, r.ta, u).multiplyScalar(1 - v).addScaledVector(slope(r.b, r.tb, u), v).length(),
            breaks,
        };
    }
    const { a, b } = parent;
    const da = new Vector3();
    const db = new Vector3();
    return {
        speed: (u) => formDerivative(a, u, da).multiplyScalar(1 - v).addScaledVector(formDerivative(b, u, db), v).length(),
        breaks: [0, 1],
    };
}

function unionBreaks(ta: readonly number[], tb: readonly number[]): number[] {
    const all = [...ta, ...tb].sort((x, y) => x - y);
    const out: number[] = [];
    for (const x of all) if (out.length === 0 || x - out[out.length - 1] > TOLERANCES.ruledChainBreakpoint) out.push(x);
    out[0] = 0;
    out[out.length - 1] = 1;
    return out;
}

/**
 * The `u` of each fraction in `fractions` (ascending, from `0` to `1`)
 * under `spacing`. The first and last come back as exactly `0` and `1`.
 * @internal
 */
export function panelBreakpoints(parent: PanelParent, fractions: readonly number[], spacing: PanelSpacing): number[] {
    const out = fractions.slice();
    if (spacing.by === 'arc-length') {
        const { speed, breaks } = speedOf(parent, spacing.alongV);
        // Cumulative length at the knots of a fine partition of each smooth span.
        const knots: number[] = [0];
        for (let s = 0; s + 1 < breaks.length; s++) {
            for (let k = 1; k <= ARC_LENGTH_SPANS; k++) knots.push(breaks[s] + ((breaks[s + 1] - breaks[s]) * k) / ARC_LENGTH_SPANS);
        }
        const piece = (x0: number, x1: number): number => {
            let sum = 0;
            for (let i = 0; i < GL.x.length; i++) sum += GL.w[i] * speed(x0 + (x1 - x0) * GL.x[i]);
            return sum * (x1 - x0);
        };
        const cum: number[] = [0];
        for (let k = 1; k < knots.length; k++) cum.push(cum[k - 1] + piece(knots[k - 1], knots[k]));
        const total = cum[cum.length - 1];
        if (!(total > 0)) throw new PanelSplitRefusal('invalid-cell', /* internal */ 'the curve measured for arc-length spacing has no length');
        for (let i = 0; i < out.length; i++) {
            const target = out[i] * total;
            if (out[i] <= 0 || out[i] >= 1) continue;
            let k = 1;
            while (k < cum.length - 1 && cum[k] < target) k++;
            // Newton from the linear guess, kept inside the knot interval.
            let lo = knots[k - 1], hi = knots[k];
            let u = lo + ((target - cum[k - 1]) / (cum[k] - cum[k - 1])) * (hi - lo);
            for (let it = 0; it < 50; it++) {
                const f = cum[k - 1] + piece(knots[k - 1], u) - target;
                if (f > 0) hi = u; else lo = u;
                const sp = speed(u);
                let next = sp > 0 ? u - f / sp : (lo + hi) / 2;
                if (!(next > lo && next < hi)) next = (lo + hi) / 2;
                if (Math.abs(next - u) <= 4 * FLOAT64_EPSILON) { u = next; break; }
                u = next;
            }
            out[i] = u;
        }
    }
    out[0] = 0;
    out[out.length - 1] = 1;
    return out;
}

// ─── The split ───────────────────────────────────────────────────

/**
 * Build the panel of `parent` over `cell` as a one-face mesh: the exact
 * piece of the parent, of the parent's face kind, wound as the parent.
 * Throws {@link PanelSplitRefusal} (`invalid-cell`,
 * `iso-curve-not-exact`).
 * @internal
 */
export function splitPanel(parent: PanelParent, cell: PanelCell, label = 'splitPanel'): HalfEdgeMesh {
    const { u0, u1, v0, v1 } = cell;
    if (!(u0 >= 0 && u1 <= 1 && u1 > u0 && v0 >= 0 && v1 <= 1 && v1 > v0)) {
        throw new PanelSplitRefusal('invalid-cell', /* internal */ `${label}: the cell [${u0}, ${u1}] × [${v0}, ${v1}] is not inside [0, 1]² with positive size`);
    }
    return parent.kind === 'ruled-chain' ? chainPanel(parent, cell, label) : railPairPanel(parent, cell, label);
}

function notExact(label: string, v: number): PanelSplitRefusal {
    return new PanelSplitRefusal('iso-curve-not-exact',
        /* internal */ `${label}: the panel boundary at v = ${v} is a blend of the rails that no edge curve represents exactly ` +
        `(a conic with a Bézier or a line, or two conics through different angles); a boundary on a rail (v = 0 or 1) always is`);
}

function railPairPanel(parent: RailPairParent, cell: PanelCell, label: string): HalfEdgeMesh {
    const { u0, u1, v0, v1 } = cell;
    const lower = panelIsoCurve(parent, v0, u0, u1);
    if (!lower) throw notExact(label, v0);
    const upper = panelIsoCurve(parent, v1, u0, u1);
    if (!upper) throw notExact(label, v1);
    const p00 = panelParentPoint(parent, u0, v0);
    const p10 = panelParentPoint(parent, u1, v0);
    const p11 = panelParentPoint(parent, u1, v1);
    const p01 = panelParentPoint(parent, u0, v1);
    const mesh = new HalfEdgeMesh();
    const [c00, c10, c11, c01] = [p00, p10, p11, p01].map((p) => mesh.addVertex(p));
    // Each curve runs u0 → u1, so its edge is laid that way; the face goes
    // on the loop c00 → c10 → c11 → c01 (rail A forward, rail B back).
    const railA = mesh.makeArcEdge(c00, c10, lower, true);
    mesh.makeArcEdge(c10, c11, LINE_CURVE, true);
    const railBForward = mesh.makeArcEdge(c01, c11, upper, true);
    mesh.makeArcEdge(c01, c00, LINE_CURVE, true);
    const face = panelFaceOn(mesh, [c00, c10, c11, c01], label);
    const a = railA.face === face ? railA : railA.twin!;
    const b = railBForward.face === face ? railBForward : railBForward.twin!;
    if (a.face !== face || b.face !== face || a.twin!.vertex !== c00 || b.twin!.vertex !== c11) {
        throw new Error(`${label}: the panel's rails are not on its loop`);
    }
    let surface: FaceSurface = { kind: 'ruled', railA: a, railB: b };
    if (parent.kind === 'developable-bezier' && isCubic(a.curve) && isCubic(b.curve) && isLangRoschelDevelopable(a, b).ok) {
        surface = { kind: 'developable-bezier', railA: a, railB: b };
    }
    face.surface = surface;
    return mesh;
}

function isCubic(c: EdgeCurve): boolean {
    return c.type === 'bezier-cubic' || c.type === 'rational-bezier-cubic';
}

/**
 * The corners of chain `C_v` over `[u0, u1]`: its ends and every
 * breakpoint inside (the rail's own on a rail, both rails' between them).
 * `null` when the chain's normalized arc length does not run linearly in
 * `u` (the panel would then be another surface).
 */
function chainCorners(r: RuledChainRails, v: number, u0: number, u1: number): Vector3[] | null {
    const breaks = v === 0 ? r.ta : v === 1 ? r.tb : unionBreaks(r.ta, r.tb);
    const us = [u0];
    for (const t of breaks) if (t - u0 > TOLERANCES.ruledChainBreakpoint && u1 - t > TOLERANCES.ruledChainBreakpoint) us.push(t);
    us.push(u1);
    const pts = us.map((u) => chainAt(r.a, r.ta, u).lerp(chainAt(r.b, r.tb, u), v));
    let total = 0;
    const len = [0];
    for (let i = 1; i < pts.length; i++) len.push((total += pts[i].distanceTo(pts[i - 1])));
    if (!(total > 0)) return null;
    for (let i = 1; i + 1 < us.length; i++) {
        if (Math.abs(len[i] / total - (us[i] - u0) / (u1 - u0)) > PARAM_RESOLUTION) return null;
    }
    return pts;
}

function chainPanel(parent: ChainParent, cell: PanelCell, label: string): HalfEdgeMesh {
    const { u0, u1, v0, v1 } = cell;
    const lower = chainCorners(parent.rails, v0, u0, u1);
    if (!lower) throw notExact(label, v0);
    const upper = chainCorners(parent.rails, v1, u0, u1);
    if (!upper) throw notExact(label, v1);
    // The parent's winding: A(u0) → B(u0) → chain B forward → B(u1) →
    // A(u1) → chain A back to A(u0).
    const ring = [lower[0], ...upper, ...lower.slice(1).reverse()];
    const mesh = new HalfEdgeMesh();
    const verts: Vertex[] = ring.map((p) => mesh.addVertex(p));
    for (let i = 0; i < verts.length; i++) mesh.makeArcEdge(verts[i], verts[(i + 1) % verts.length], LINE_CURVE, true);
    const face = panelFaceOn(mesh, verts, label);
    const find = (from: Vertex, to: Vertex): HalfEdge => {
        const h = mesh.findHalfEdge(from, to);
        if (!h || h.face !== face) throw new Error(`${label}: the panel's loop is not wound as built`);
        return h;
    };
    const nUp = upper.length;
    const rulingA = find(verts[0], verts[1]);
    const rulingB = find(verts[nUp], verts[nUp + 1]);
    if (verts.length === 4) {
        // Four corners: a ruled quad. Chain B runs forward on this loop, so
        // it is the quad's rail A; chain A, walked back, its rail B.
        face.surface = { kind: 'ruled', railA: find(verts[1], verts[2]), railB: find(verts[3], verts[0]) };
    } else {
        face.surface = { kind: 'ruled-chain', rulingA, rulingB };
    }
    return mesh;
}
