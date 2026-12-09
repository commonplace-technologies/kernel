/**
 * Hand-built trimmed NURBS faces (ADR-006 addendum, "Sew and trim" part 2):
 * a bicubic bump trimmed to a rectangle of its domain, optionally with a
 * rectangular hole, every boundary half-edge carrying its trim curve.
 *
 * The trims run along iso-lines, so each edge's 3D curve is exactly the
 * surface's iso-curve over the trim's range (a cubic Bézier, cut out of
 * the patch's row by blossoming): the fixture is exact, tolerance 0.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal, type BrepEdgeUse, type BrepShellSpec } from './BrepShellBuilder';
import type { BezierCurve } from './EdgeCurve';
import type { FaceSurface, NurbsSurfaceBicubicFaceSurface } from './FaceSurface';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import type { ParametricTrimCurve } from './ParametricTrim';

/** A 4 × 4 single-span bicubic bump over `[0, size]²`, peak `height`.
 * @internal */
export function bumpNurbs(size = 10, height = 3): NurbsSurfaceBicubic {
    const controls: Vector3[] = [];
    const h = [0, 1, 1, 0];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
        controls.push(new Vector3((size * i) / 3, (size * j) / 3, height * h[i] * h[j] + 0.4 * height * (i / 3) * (1 - j / 3)));
    }
    return {
        degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights: controls.map(() => 1),
        knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    };
}

/** De Casteljau at `t` of four points. */
function casteljau(p: readonly Vector3[], t: number): Vector3 {
    const a = p.map((q) => q.clone());
    for (let r = 1; r < 4; r++) for (let i = 0; i < 4 - r; i++) a[i].lerp(a[i + 1], t);
    return a[0];
}

/** The cubic's blossom `P(t1, t2, t3)`. */
function blossom(p: readonly Vector3[], ts: [number, number, number]): Vector3 {
    let a = p.map((q) => q.clone());
    for (const t of ts) a = a.slice(0, -1).map((q, i) => q.clone().lerp(a[i + 1], t));
    return a[0];
}

/** The iso-curve of a single-span bicubic: `v = c` along `u` (`dir` 'u'), or `u = c` along `v`, over `[a, b]` of its parameter. */
function isoCurve(s: NurbsSurfaceBicubic, dir: 'u' | 'v', c: number, a: number, b: number): BezierCurve {
    const row: Vector3[] = [];
    for (let k = 0; k < 4; k++) {
        const across = [0, 1, 2, 3].map((m) => (dir === 'u' ? s.controls[k * 4 + m] : s.controls[m * 4 + k]));
        row.push(casteljau(across, c));
    }
    return { type: 'bezier-cubic', controls: [blossom(row, [a, a, a]), blossom(row, [a, a, b]), blossom(row, [a, b, b]), blossom(row, [b, b, b])] };
}

/** A straight trim from `p` to `q` in `(u, v)`, as one cubic piece.
 * @internal */
export function lineTrim(p: readonly [number, number], q: readonly [number, number], tolerance = 0): ParametricTrimCurve {
    const at = (t: number) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t] as const;
    return { type: 'parametric-rational-bezier-cubic', pieces: [{ controls: [at(0), at(1 / 3), at(2 / 3), at(1)], weights: [1, 1, 1, 1] }], tolerance };
}

/** The point of the surface at `(u, v)`. */
function pointAt(s: NurbsSurfaceBicubic, u: number, v: number): Vector3 {
    const across = [0, 1, 2, 3].map((k) => casteljau([0, 1, 2, 3].map((m) => s.controls[k * 4 + m]), v));
    return casteljau(across, u);
}

/**
 * What {@link trimmedBumpSpec} builds.
 * @internal
 */
export interface TrimmedBump {
    spec: BrepShellSpec;
    nurbs: NurbsSurfaceBicubic;
    surface: FaceSurface;
}

/**
 * The spec of a bump trimmed to `[lo, hi]²` of its domain, with a hole
 * `[hlo, hhi]²` when `hole` is given. Each rectangle side is one edge.
 * @internal
 */
export function trimmedBumpSpec(opts: { lo?: number; hi?: number; hole?: [number, number]; size?: number } = {}): TrimmedBump {
    const lo = opts.lo ?? 0.2, hi = opts.hi ?? 0.8;
    const nurbs = bumpNurbs(opts.size ?? 10);
    const patch: NurbsSurfaceBicubicFaceSurface = { kind: 'nurbs-surface-bicubic', surface: nurbs };
    const surface: FaceSurface = { kind: 'trimmed-patch', patch, reversed: false };
    const vertices: Vector3[] = [];
    const edges: BrepShellSpec['edges'][number][] = [];
    /** A rectangle's loop, counter-clockwise in (u, v) unless `cw`. */
    const rect = (a: number, b: number, cw: boolean): BrepEdgeUse[] => {
        const corners: [number, number][] = [[a, a], [b, a], [b, b], [a, b]];
        const base = vertices.length;
        for (const [u, v] of corners) vertices.push(pointAt(nurbs, u, v));
        // Edges run counter-clockwise; a clockwise loop runs each reversed.
        const sides: BezierCurve[] = [
            isoCurve(nurbs, 'u', a, a, b), isoCurve(nurbs, 'v', b, a, b),
            reversed(isoCurve(nurbs, 'u', b, a, b)), reversed(isoCurve(nurbs, 'v', a, a, b)),
        ];
        const ids = sides.map((curve, k) => edges.push({ from: base + k, to: base + ((k + 1) % 4), curve }) - 1);
        const uses: BrepEdgeUse[] = ids.map((edge, k) => ({ edge, reversed: false, paramTrim: lineTrim(corners[k], corners[(k + 1) % 4]) }));
        if (!cw) return uses;
        return uses.reverse().map((x) => ({ edge: x.edge, reversed: true, paramTrim: reverseTrim(x.paramTrim!) }));
    };
    const loops = [rect(lo, hi, false)];
    if (opts.hole) loops.push(rect(opts.hole[0], opts.hole[1], true));
    return { spec: { vertices, edges, faces: [{ surface, loops }] }, nurbs, surface };
}

function reversed(c: BezierCurve): BezierCurve {
    return { type: 'bezier-cubic', controls: [c.controls[3], c.controls[2], c.controls[1], c.controls[0]] };
}

function reverseTrim(t: ParametricTrimCurve): ParametricTrimCurve {
    const p = t.pieces[0];
    return { ...t, pieces: [{ controls: [p.controls[3], p.controls[2], p.controls[1], p.controls[0]], weights: [p.weights[3], p.weights[2], p.weights[1], p.weights[0]] }] };
}

/** Build {@link trimmedBumpSpec} into `mesh`; throws on a refusal.
 * @internal */
export function buildTrimmedBump(mesh: HalfEdgeMesh, opts: Parameters<typeof trimmedBumpSpec>[0] = {}): TrimmedBump {
    const b = trimmedBumpSpec(opts);
    const r = buildBrepShell(mesh, b.spec);
    if (isBrepShellRefusal(r)) throw new Error(r.detail);
    return b;
}

/** The surface point at `(u, v)` of the bump the fixture uses.
 * @internal */
export function bumpPoint(nurbs: NurbsSurfaceBicubic, u: number, v: number): Vector3 {
    return pointAt(nurbs, u, v);
}

/**
 * The bump trimmed to `[0.2, 0.8]²` as two faces meeting along `u = 0.5`:
 * an open sheet of two trimmed patches (ABC 0007 00073035's shape).
 * @internal
 */
export function buildTwoFaceBump(mesh: HalfEdgeMesh): void {
    const nurbs = bumpNurbs();
    const surface: FaceSurface = { kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic', surface: nurbs }, reversed: false };
    const uv: [number, number][] = [[0.2, 0.2], [0.5, 0.2], [0.8, 0.2], [0.8, 0.8], [0.5, 0.8], [0.2, 0.8]];
    const iso = (from: number, to: number): BezierCurve => {
        const [p, q] = [uv[from], uv[to]];
        return p[1] === q[1] ? isoCurve(nurbs, 'u', p[1], p[0], q[0]) : isoCurve(nurbs, 'v', p[0], p[1], q[1]);
    };
    const ends: [number, number][] = [[0, 1], [1, 2], [2, 3], [4, 3], [5, 4], [0, 5], [1, 4]];
    const edges = ends.map(([from, to]) => ({ from, to, curve: iso(from, to) }));
    const edgeUse = (edge: number, rev: boolean): BrepEdgeUse => {
        const [a, b] = rev ? [ends[edge][1], ends[edge][0]] : ends[edge];
        return { edge, reversed: rev, paramTrim: lineTrim(uv[a], uv[b]) };
    };
    const spec: BrepShellSpec = {
        vertices: uv.map(([u, v]) => pointAt(nurbs, u, v)),
        edges,
        faces: [
            { surface, loops: [[edgeUse(0, false), edgeUse(6, false), edgeUse(4, true), edgeUse(5, true)]] },
            { surface, loops: [[edgeUse(1, false), edgeUse(2, false), edgeUse(3, true), edgeUse(6, true)]] },
        ],
    };
    const r = buildBrepShell(mesh, spec);
    if (isBrepShellRefusal(r)) throw new Error(r.detail);
}
