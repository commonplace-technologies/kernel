/**
 * ADR-029 — a sweep whose frame turns the profile along a flat ellipse or
 * Bézier path piece, exact.
 *
 * Along a curve `C` that lies in one plane (normal `B`), a frame that
 * turns with the path and does not roll (rotation-minimizing, parallel
 * transport, and the fixed-up frame when the plane is horizontal) is
 * `(T, N, B)`: the tangent, the in-plane normal `N = T × B` up to sign, and
 * `B` itself, which never turns. A profile corner placed at `a·N + b·B`
 * from the path's start therefore traces
 *
 *     C(t) + b·B + a·N(t),
 *
 * the curve's offset by `a` in its plane, lifted by `b`. That is not a
 * rational curve (`N` has `|C′|` under it), but it is exactly a curve of
 * the vocabulary: on the general cylinder `S(t, v) = C(t) + v·B` (its unit
 * normal is `±N`), the row `v = b` lifted along the normal by `a`, a
 * by-value trim rim (`RailTrimRim`, `{ host, uv-line, offset }`).
 *
 * The wall a straight profile edge sweeps is ruled between its two
 * corners' rims at equal `t`, each ruling the profile edge where the
 * profile stands at `t`: a `trimmed-rail` on the two rims (a flat wall,
 * the two corners at one height, is `planar`). Every such wall is
 * developable: its normal `a′·B − b′·N` is constant along a ruling.
 *
 * Left to the chords (`planPathStations` then follows the curve along
 * them): a curve that is not flat, a fixed-up frame on a plane that is not
 * horizontal, a curved profile edge (its sweep has no straight rulings and
 * no form in the vocabulary), an offset that folds where the curve bends
 * tighter than the profile reaches, and a sharp corner beside the curve.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EdgeCurve, EllipseCurve } from './EdgeCurve';
import { bezierWeights, isBezierKind, narrowestBezierKind } from './EdgeCurve';
import { normalizeConic } from '../math/EllipseMath';
import { railDerivative, railPairNormal, railPoint, type RailCurveValue, type RailPairValue, type RailTrimRim } from '../math/RailPairEval';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { setEdgeCurve } from './RadialRingCore';
import { railsFacingLoop } from './DevelopableSheetOffset';
import { TOLERANCES } from '../math/KernelTolerances';
import type { FrameMode } from './Sweep';

/**
 * A strip of the sweep along a flat curve piece: `curve` walked from the
 * run's first station, `normal` its plane's unit normal.
 * @internal
 */
export interface PlanarCurveRun {
    kind: 'offset';
    curve: RailCurveValue;
    normal: Vector3;
}

/**
 * A flat curve piece of the path: its ends and the run that follows it.
 * @internal
 */
export interface PlanarCurvePiece {
    from: Vector3;
    to: Vector3;
    run: PlanarCurveRun;
}

/** Most an ellipse piece turns (its parameter), so each wall is a four-sided patch. */
const MAX_ELLIPSE_STEP = Math.PI / 2;

/** `c` walked the other way. */
function reversedCurve(c: RailCurveValue): RailCurveValue | null {
    if (c.type === 'ellipse') return normalizeConic({ ...c, center: c.center.clone(), axisU: c.axisU.clone(), axisV: c.axisV.clone(), startAngle: c.startAngle + c.sweepAngle, sweepAngle: -c.sweepAngle });
    if (!isBezierKind(c)) return null;
    const w = bezierWeights(c);
    return narrowestBezierKind([...c.controls].reverse().map((p) => p.clone()), w ? [...w].reverse() : null);
}

/** `c` moved by `d`. */
function translatedCurve(c: RailCurveValue, d: Vector3): RailCurveValue {
    if (c.type === 'ellipse') return { ...c, center: c.center.clone().add(d), axisU: c.axisU.clone(), axisV: c.axisV.clone() };
    if (isBezierKind(c)) {
        const w = bezierWeights(c);
        return narrowestBezierKind(c.controls.map((p) => p.clone().add(d)), w ? [...w] : null);
    }
    throw new Error('SweepPlanarCurve: not a curve this module moves.');
}

/** The unit normal of the plane a curve lies in, or `null` if it is not flat (or is straight). */
function planeNormal(c: RailCurveValue, scale: number): Vector3 | null {
    if (c.type === 'ellipse') {
        const n = c.axisU.clone().cross(c.axisV);
        return n.lengthSq() > 0 ? n.normalize() : null;
    }
    if (!isBezierKind(c)) return null;
    const p = c.controls;
    const n = new Vector3();
    for (let i = 0; i < p.length; i++) {
        const a = p[i], b = p[(i + 1) % p.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    if (!(n.length() > TOLERANCES.derivedFollowRel * scale * scale)) return null;
    n.normalize();
    const tol = TOLERANCES.derivedFollowRel * scale;
    return p.every((q) => Math.abs(q.clone().sub(p[0]).dot(n)) <= tol) ? n : null;
}

/**
 * The flat curve pieces a path edge `h` (an ellipse or a Bézier, walked
 * from `from` to `to`) is followed along exactly under `frameMode`, or
 * `null` when it is not one this module carries (then followed along its
 * chords).
 * @internal
 */
export function planarCurvePieces(h: HalfEdge, from: Vector3, to: Vector3, frameMode: FrameMode): PlanarCurvePiece[] | null {
    // The walls' rims are read through the developed-arc chunk.
    if (!developedArcImplOrNull()) return null;
    const c: EdgeCurve = h.curve;
    if (c.type !== 'ellipse' && !isBezierKind(c)) return null;
    const scale = Math.max(1, from.distanceTo(to), from.length(), to.length());
    const tol = TOLERANCES.derivedFollowRel * scale;
    let curve: RailCurveValue = c as RailCurveValue;
    if (railPoint(curve, 0).distanceTo(from) > railPoint(curve, 1).distanceTo(from)) {
        const r = reversedCurve(curve);
        if (!r) return null;
        curve = r;
    }
    if (railPoint(curve, 0).distanceTo(from) > tol * 16 || railPoint(curve, 1).distanceTo(to) > tol * 16) return null;
    const normal = planeNormal(curve, scale);
    if (!normal) return null;
    if (frameMode === 'fixed-up' && 1 - Math.abs(normal.z) > TOLERANCES.sinThetaDegeneracy) return null;
    if (frameMode === 'translation') return null;
    const pieces: RailCurveValue[] = [];
    if (curve.type === 'ellipse') {
        const e: EllipseCurve = curve;
        const n = Math.max(1, Math.ceil(Math.abs(e.sweepAngle) / MAX_ELLIPSE_STEP - TOLERANCES.derivedFollowRel));
        for (let k = 0; k < n; k++) {
            pieces.push(normalizeConic({ ...e, center: e.center.clone(), axisU: e.axisU.clone(), axisV: e.axisV.clone(), startAngle: e.startAngle + (k / n) * e.sweepAngle, sweepAngle: e.sweepAngle / n }));
        }
    } else pieces.push(curve);
    const out: PlanarCurvePiece[] = [];
    let at = from.clone();
    pieces.forEach((p, k) => {
        const end = k + 1 === pieces.length ? to.clone() : railPoint(p, 1);
        out.push({ from: at, to: end, run: { kind: 'offset', curve: p, normal: normal.clone() } });
        at = end;
    });
    // A tangent at every end (no cusp).
    for (const p of out) {
        for (const t of [0, 1]) if (!(railDerivative(p.run.curve, t).lengthSq() > 0)) return null;
    }
    return out;
}

/**
 * The unit tangent of a flat curve run at its start (`0`) or end (`1`).
 * @internal
 */
export function planarCurveTangent(run: PlanarCurveRun, t: 0 | 1): Vector3 {
    return railDerivative(run.curve, t).normalize();
}

/**
 * The general cylinder of a run over the heights `lo..hi` along its
 * normal: `S(t, v) = C(t) + (lo + v·(hi − lo))·B`.
 */
function hostOf(run: PlanarCurveRun, lo: number, hi: number): RailPairValue {
    return {
        railA: translatedCurve(run.curve, run.normal.clone().multiplyScalar(lo)),
        railB: translatedCurve(run.curve, run.normal.clone().multiplyScalar(hi)),
    };
}

/**
 * Each profile corner's rim along `run`: `corners` the profile as placed
 * at the run's first station. `null` when a corner does not stand in the
 * plane square to the path there, or an offset folds (its rim turns back
 * where the curve bends tighter than the corner's reach).
 * @internal
 */
export function planarCurveRims(run: PlanarCurveRun, corners: readonly Vector3[]): RailTrimRim[] | null {
    const c0 = railPoint(run.curve, 0);
    const t0 = railDerivative(run.curve, 0).normalize();
    const heights = corners.map((p) => p.clone().sub(c0).dot(run.normal));
    let lo = Math.min(...heights), hi = Math.max(...heights);
    const extent = Math.max(1, ...corners.map((p) => p.distanceTo(c0)));
    if (!(hi - lo > TOLERANCES.derivedFollowRel * extent)) {
        // A profile flat in the path's plane: any band holds it.
        lo -= extent;
        hi += extent;
    }
    const host = hostOf(run, lo, hi);
    const rims: RailTrimRim[] = [];
    const tol = TOLERANCES.derivedFollowRel * extent * 16;
    for (let j = 0; j < corners.length; j++) {
        const d = corners[j].clone().sub(c0);
        if (Math.abs(d.dot(t0)) > tol) return null;
        const v = (heights[j] - lo) / (hi - lo);
        const n0 = railPairNormal(host, 0, v);
        if (!(n0.lengthSq() > 0)) return null;
        const offset = d.dot(n0.normalize());
        rims.push({ type: 'trim-rim', host, uvCurve: { type: 'uv-line', start: [0, v], end: [1, v] }, offset });
    }
    // No rim turns back: along each, every step goes the way the path does.
    const STEPS = 64;
    for (const rim of rims) {
        let prev = railPoint(rim, 0), prevC = c0;
        for (let i = 1; i <= STEPS; i++) {
            const t = i / STEPS;
            const p = railPoint(rim, t), q = railPoint(run.curve, t);
            if (!(p.clone().sub(prev).dot(q.clone().sub(prevC)) > 0)) return null;
            prev = p;
            prevC = q;
        }
    }
    return rims;
}

/**
 * Make the strip from ring `a` to ring `b` (profile order) along `run`
 * exact: each long edge its corner's rim, each wall the surface ruled
 * between its two rims (flat where both corners stand at one height).
 * Throws when the rims do not reach ring `b` (the plan and the build
 * disagree).
 * @internal
 */
export function applyPlanarCurveRun(mesh: HalfEdgeMesh, run: PlanarCurveRun, a: readonly Vertex[], b: readonly Vertex[], strip: readonly Face[]): void {
    const rims = planarCurveRims(run, a.map((v) => v.position));
    if (!rims) throw new Error('sweepExact: a strip along a curved path has no rims.');
    const extent = Math.max(1, ...a.map((v) => v.position.distanceTo(a[0].position)));
    const tol = TOLERANCES.derivedFollowRel * extent * 64;
    for (let j = 0; j < a.length; j++) {
        if (railPoint(rims[j], 1).distanceTo(b[j].position) > tol) throw new Error('sweepExact: a rim along a curved path misses its station.');
        const h = mesh.findHalfEdge(a[j], b[j]) ?? mesh.findHalfEdge(b[j], a[j]);
        if (!h) throw new Error('sweepExact: a strip edge along the path did not form.');
        setEdgeCurve(h, rims[j]);
    }
    for (const wall of strip) {
        const vs = mesh.getFaceVertices(wall, 'outer');
        const js = a.map((_, j) => j).filter((j) => vs.includes(a[j]) && vs.includes(b[j]));
        if (vs.length !== 4 || js.length !== 2) continue;
        const [j, k] = js;
        const height = (r: RailTrimRim) => (r.uvCurve.type === 'uv-line' ? r.uvCurve.start[1] : NaN);
        const flat = Math.abs(height(rims[j]) - height(rims[k])) <= TOLERANCES.derivedFollowRel;
        if (flat) {
            wall.surface = { kind: 'planar' };
        } else {
            const rails = railsFacingLoop(mesh, wall, { railA: rims[j], railB: rims[k] });
            if (!rails) throw new Error('sweepExact: a wall along a curved path has no side to face.');
            wall.surface = { kind: 'trimmed-rail', rails, sourceKind: 'ruled' };
        }
        mesh.reindexFace(wall);
    }
}
