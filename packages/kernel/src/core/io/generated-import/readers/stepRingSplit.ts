/**
 * A whole circle (or ellipse) edge on one vertex, found at a `θ` about a
 * surface's axis (`ringAngleAt`) and cut there in two (`splitRingAt`):
 * the same curve, with a second vertex on it.
 *
 * A band given without a seam is seamed along a meridian from a vertex
 * of one end circle to one of the other (`StepBrep.seamBand`). Where the
 * meridian through the circles' vertices crosses a hole in the band and
 * the vertices cannot be moved round (a neighbor's seam already ends at
 * one), the seam goes where the meridian is clear, on a vertex cut into
 * each circle there. Run through the hole, the seam would join the band
 * across a gap that has no surface: ABC 00067966's 31.75 mm cylinder
 * with a window cut through its underside, read as a band with a
 * handle (genus 4 where the part has 3).
 * @internal
 */
import { ANGULAR_RESOLUTION } from '../../../math/tolerances/basis';
import { vec } from './stepGeometry';
import type { ImportShellArc, Vec3 } from '../ImportIR';
import type { ShellEdgeCurve, ShellTrim } from './brepShell';
import { reverseCurve } from './stepEdgeConics';
import { conicArc, type RevolvedSurface } from './stepSurface';
import type { ImportNurbsCurve } from '../importNurbs';
import * as libm from '../../../math/fdlibm';

const TWO_PI = 2 * Math.PI;
/** `x` into (−π, π]. */
const wrapPi = (x: number): number => x - TWO_PI * Math.ceil((x - Math.PI) / TWO_PI);
/** `x` into [0, 2π). */
const wrap2Pi = (x: number): number => ((x % TWO_PI) + TWO_PI) % TWO_PI;

/**
 * The point of the conic `arc` at its parameter `t`.
 * @internal
 */
export function ringPoint(arc: ImportShellArc, t: number): Vec3 {
    const y = vec.cross(arc.normal, arc.refAxis), rb = arc.minor ?? arc.radius;
    return vec.add(vec.add(arc.center, vec.mul(arc.refAxis, arc.radius * libm.cos(t))), vec.mul(y, rb * libm.sin(t))) as Vec3;
}

/**
 * The conic's parameter whose point is at `theta` about `s`'s axis:
 * sampled by the degree, then narrowed by ternary search; `null` where
 * no point of it is that near (`ANGULAR_RESOLUTION`).
 * @internal
 */
export function ringAngleAt(arc: ImportShellArc, theta: number, s: RevolvedSurface): number | null {
    const off = (t: number) => Math.abs(wrapPi(s.local(ringPoint(arc, t)).theta - theta));
    let best = 0, bd = Infinity;
    for (let i = 0; i < 360; i++) { const t = (TWO_PI * i) / 360; const d = off(t); if (d < bd) { bd = d; best = t; } }
    let lo = best - TWO_PI / 360, hi = best + TWO_PI / 360;
    for (let i = 0; i < 100; i++) {
        const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
        if (off(m1) < off(m2)) hi = m2; else lo = m1;
    }
    const t0 = (lo + hi) / 2;
    return off(t0) > ANGULAR_RESOLUTION ? null : t0;
}

/**
 * Does the whole conic's NURBS run counter-clockwise about its arc's
 * normal (as `conicArc` makes it)?
 * @internal
 */
export function ringRunsCcw(arc: ImportShellArc, n: ImportNurbsCurve): boolean {
    const p0 = n.controls[0], tangent = vec.sub(n.controls[1], p0);
    return vec.dot(tangent, vec.cross(arc.normal, vec.sub(p0, arc.center))) > 0;
}

/**
 * The whole conic `arc` (its NURBS `n`) started instead at its parameter
 * `t0`: the same curve, run the way `n` runs.
 * @internal
 */
export function ringFrom(arc: ImportShellArc, n: ImportNurbsCurve, t0: number, curveOf: (n: ImportNurbsCurve) => ShellEdgeCurve): ShellEdgeCurve {
    const ccw = conicArc({ o: arc.center, x: arc.refAxis, y: vec.cross(arc.normal, arc.refAxis), z: arc.normal }, arc.radius, arc.minor ?? arc.radius, t0, TWO_PI);
    const moved = curveOf(ringRunsCcw(arc, n) ? ccw : reverseCurve(ccw));
    moved.arc = { ...arc, startAngle: t0 };
    return moved;
}

/** Is `c` a whole conic {@link splitRingAt} can cut at `theta` about `s`'s axis? */
const wholeRing = (c: ShellEdgeCurve): c is ShellEdgeCurve & { arc: ImportShellArc; nurbs: ImportNurbsCurve } =>
    !!c.arc && !!c.nurbs && Math.abs(Math.abs(c.arc.sweepAngle) - TWO_PI) <= ANGULAR_RESOLUTION;

/**
 * Can {@link splitRingAt} cut the edge `c` at `theta` about `s`'s axis?
 * @internal
 */
export function canSplitRingAt(c: ShellEdgeCurve, theta: number, s: RevolvedSurface): boolean {
    return wholeRing(c) && ringAngleAt(c.arc, theta, s) !== null;
}

/**
 * The edges a ring cut in two leaves, where it is held.
 * @internal
 */
export interface RingHost {
    vertices: Vec3[];
    edges: ShellEdgeCurve[];
    edgeEnds: [number, number][];
    edgeSource: unknown[];
    edgeOnTol: number[];
    curveOf(n: ImportNurbsCurve): ShellEdgeCurve;
}

/**
 * Cuts the whole conic edge `e` (on one vertex `v`) at its point at
 * `theta` about `s`'s axis: `e` becomes the run from `v` to a new vertex
 * `w` there, in its direction, and a new edge the run from `w` back to
 * `v`. Neither keeps the file's curve entity (its pcurves are of the
 * whole). `null`, with nothing changed, where `e` is no such edge or no
 * point of it is at `theta`; `[v, e]`, the same, where `v` is there
 * already; else `[w, the new edge]`.
 * @internal
 */
export function splitRingAt(host: RingHost, e: number, theta: number, s: RevolvedSurface): [number, number] | null {
    const c = host.edges[e];
    const [v, v1] = host.edgeEnds[e];
    if (!wholeRing(c) || v !== v1) return null;
    const arc = c.arc, tw = ringAngleAt(arc, theta, s);
    if (tw === null) return null;
    const y = vec.cross(arc.normal, arc.refAxis), rb = arc.minor ?? arc.radius;
    const local = vec.sub(host.vertices[v], arc.center);
    const tv = libm.atan2(vec.dot(local, y) / rb, vec.dot(local, arc.refAxis) / arc.radius);
    const frame = { o: arc.center, x: arc.refAxis, y, z: arc.normal };
    // Each run as the edge goes: from `from` by `sweep` (signed), its NURBS made counter-clockwise and turned where it goes the other way.
    const piece = (from: number, sweep: number): ShellEdgeCurve => {
        const ccw = conicArc(frame, arc.radius, rb, sweep > 0 ? from : from + sweep, Math.abs(sweep));
        const curve = host.curveOf(sweep > 0 ? ccw : reverseCurve(ccw));
        curve.arc = { ...arc, startAngle: from, sweepAngle: sweep };
        return curve;
    };
    const ccw = ringRunsCcw(arc, c.nurbs), d = ccw ? wrap2Pi(tw - tv) : -wrap2Pi(tv - tw);
    // Its vertex already there: nothing to cut.
    if (Math.abs(d) <= ANGULAR_RESOLUTION || TWO_PI - Math.abs(d) <= ANGULAR_RESOLUTION) return [v, e];
    const w = host.vertices.push(ringPoint(arc, tw)) - 1;
    host.edges[e] = piece(tv, d);
    host.edgeEnds[e] = [v, w];
    host.edgeSource[e] = null;
    const e2 = host.edges.push(piece(tw, ccw ? TWO_PI - d : -(TWO_PI + d))) - 1;
    host.edgeEnds.push([w, v]);
    host.edgeSource[e2] = null;
    host.edgeOnTol[e2] = host.edgeOnTol[e];
    return [w, e2];
}

/**
 * A loop's trims with every use of ring `e` (on `v`) cut at `w`, as
 * {@link splitRingAt} cut it, `e2` the run from `w` back to `v`; the same
 * array where the loop does not use `e`.
 * @internal
 */
export function splitRingTrims(trims: ShellTrim[], e: number, e2: number, v: number, w: number): ShellTrim[] {
    if (!trims.some((t) => t.edge === e)) return trims;
    return trims.flatMap((t) => t.edge !== e ? [t]
        : t.rev ? [{ edge: e2, rev: true, sv: v, ev: w }, { edge: e, rev: true, sv: w, ev: v }]
            : [{ edge: e, rev: false, sv: v, ev: w }, { edge: e2, rev: false, sv: w, ev: v }]);
}
