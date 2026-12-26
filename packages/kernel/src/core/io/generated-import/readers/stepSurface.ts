/**
 * ADR-131 S2 — STEP's surfaces of revolution (`CYLINDRICAL_SURFACE`,
 * `CONICAL_SURFACE`, `SPHERICAL_SURFACE`, `TOROIDAL_SURFACE`) and its
 * conic arcs, each as its exact rational NURBS form (D3).
 *
 * Each surface is a meridian turned about its frame's `z`: a line
 * (cylinder, cone) or a circle (sphere, torus) in the `(ρ, z)` half
 * plane. Its STEP parameters are the turn's angle `θ` and the meridian's
 * own `m` (the height for a line, the angle for a circle), so a face's
 * NURBS form is built over the face's own extent in them: `u` runs the
 * rational quadratic arcs of `θ` and `v` the meridian, `S_u × S_v` the
 * STEP surface's own normal. The map from `θ` (or a circle's `m`) to the
 * arc's parameter is not affine: {@link arcParam} inverts it.
 * @internal
 */
import type { ImportNurbsCurve } from '../importNurbs';
import type { ImportNurbsSurface, ImportShellArc, Vec3 } from '../ImportIR';
import type { StepEntity } from '../../StepFile';
import { StepUnsupported, vec, type Frame, type StepGeometry } from './stepGeometry';
import { UNIT_ZERO } from '../../../math/tolerances/basis';
import { STEP_SPHERE_POLE_NEAR_REL, STEP_TRIM_SAMPLES } from '../../../math/tolerances/io';
import { hypot2 } from '../../../math/hypot';
import { say, sentences } from '../../../messages/say';
import * as libm from '../../../math/fdlibm';

const QUARTER = Math.PI / 2;
const TWO_PI = 2 * Math.PI;
/** The turn between neighbors of a Fibonacci lattice on the sphere. */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** Directions tried for a sphere's axis (about 7° apart). */
const SPHERE_AXIS_TRIES = 512;

/**
 * Rational quadratic arcs of the unit circle from angle `a0` through
 * `span` (at most 2π), each at most a quarter turn; the parameter runs
 * 0 to `n`, one per arc.
 * @internal
 */
export interface Arc { a0: number; span: number; n: number; delta: number }

/** @internal */
export function arcOf(a0: number, span: number): Arc {
    // A hair over a quarter's multiple, from rounding, is not another arc.
    const n = Math.max(1, Math.ceil(span / QUARTER - UNIT_ZERO));
    return { a0, span, n, delta: span / n };
}

/**
 * The arcs' controls on the unit circle, their weights and knots. A full turn's last control is its first, exactly.
 * @internal
 */
export function arcNet(arc: Arc): { pts: [number, number][]; weights: number[]; knots: number[] } {
    const pts: [number, number][] = [];
    const weights: number[] = [];
    const h = arc.delta / 2, c = libm.cos(h);
    for (let k = 0; k < arc.n; k++) {
        const a = arc.a0 + k * arc.delta;
        pts.push([libm.cos(a), libm.sin(a)]);
        weights.push(1);
        pts.push([libm.cos(a + h) / c, libm.sin(a + h) / c]);
        weights.push(c);
    }
    const end = arc.a0 + arc.span;
    pts.push(arc.span >= TWO_PI ? [pts[0][0], pts[0][1]] : [libm.cos(end), libm.sin(end)]);
    weights.push(1);
    const knots = [0, 0, 0];
    for (let k = 1; k < arc.n; k++) knots.push(k, k);
    knots.push(arc.n, arc.n, arc.n);
    return { pts, weights, knots };
}

/** The angle, from the arc's start, of a point at `s ∈ [0, 1]` along one of its quarter arcs. */
function localAngle(arc: Arc, s: number): number {
    const h = arc.delta / 2, c = libm.cos(h);
    const b0 = (1 - s) * (1 - s), b1 = 2 * s * (1 - s) * c, b2 = s * s;
    // Controls (1, 0), (1, tan h), (cos δ, sin δ) with weights 1, c, 1: the homogeneous sum (b1 carries c).
    const x = b0 + b1 + b2 * libm.cos(arc.delta);
    const y = b1 * libm.tan(h) + b2 * libm.sin(arc.delta);
    return libm.atan2(y, x);
}

/**
 * The angle at arc parameter `u` (0 to `n`).
 * @internal
 */
export function arcAngle(arc: Arc, u: number): number {
    const k = Math.min(arc.n - 1, Math.max(0, Math.floor(u)));
    return arc.a0 + k * arc.delta + localAngle(arc, Math.min(1, Math.max(0, u - k)));
}

/**
 * The arc parameter (0 to `n`) of angle `phi` (in `[a0, a0 + span]`, clamped).
 * @internal
 */
export function arcParam(arc: Arc, phi: number): number {
    const rel = Math.min(arc.span, Math.max(0, phi - arc.a0));
    const k = Math.min(arc.n - 1, Math.floor(rel / arc.delta));
    const psi = rel - k * arc.delta;
    if (psi <= 0) return k;
    if (psi >= arc.delta) return k + 1;
    // The rational quadratic of a circular arc of half angle h (middle weight cos h) runs through its angle with
    // the tangent of the half angle: tan((ψ − h)/2) = (2s − 1)·tan(h/2), inverted here in closed form.
    const h = arc.delta / 2;
    const s = (1 + libm.tan((psi - h) / 2) / libm.tan(h / 2)) / 2;
    return k + Math.min(1, Math.max(0, s));
}

/**
 * A conic arc (a circle when `a = b`) in a frame's x–y plane, from angle
 * `t0` counter-clockwise through `span`, as its exact rational quadratic.
 * @internal
 */
export function conicArc(f: Frame, a: number, b: number, t0: number, span: number): ImportNurbsCurve {
    const net = arcNet(arcOf(t0, span));
    const controls = net.pts.map(([x, y]) => vec.add(vec.add(f.o, vec.mul(f.x, a * x)), vec.mul(f.y, b * y)));
    return { degree: 2, knots: net.knots, controls, weights: net.weights };
}

/** The meridian in the `(ρ, z)` half plane: a line `ρ = r0 + slope·z` (`m = z`), or a circle about `(rc, 0)` of radius `a` (`m` its angle). */
type Meridian = { kind: 'line'; r0: number; slope: number } | { kind: 'circle'; rc: number; a: number };

/**
 * A surface of revolution about its frame's `z`, by its STEP parameters.
 * @internal
 */
export class RevolvedSurface {
    readonly type: string;
    readonly frame: Frame;
    readonly meridian: Meridian;
    constructor(type: string, frame: Frame, meridian: Meridian) {
        this.type = type;
        this.frame = frame;
        this.meridian = meridian;
    }

    /** Whether `m` turns all the way round (a torus's tube). */
    get periodicM(): boolean {
        return this.meridian.kind === 'circle' && this.meridian.rc > 0;
    }

    /** How far `p` is from the surface. */
    distanceTo(p: Vec3): number {
        const { rho } = this.local(p), z = vec.dot(vec.sub(p, this.frame.o), this.frame.z), md = this.meridian;
        return md.kind === 'line' ? Math.abs(rho - md.r0 - md.slope * z) / hypot2(1, md.slope) : Math.abs(hypot2(rho - md.rc, z) - md.a);
    }

    /** The radius at which `m` moves a point: for the turn's tolerance. */
    get meridianScale(): number {
        return this.meridian.kind === 'line' ? hypot2(1, this.meridian.slope) : this.meridian.a;
    }

    /** A point's `θ` (in (−π, π]), its distance `ρ` from the axis, and its `m` (its nearest point's on the meridian). */
    local(p: Vec3): { theta: number; rho: number; m: number } {
        const d = vec.sub(p, this.frame.o);
        const x = vec.dot(d, this.frame.x), y = vec.dot(d, this.frame.y), z = vec.dot(d, this.frame.z);
        const rho = hypot2(x, y);
        const md = this.meridian;
        // The foot of the point on the meridian: a point off a cone by `d` read at its own `z` would be `d·√(1 + slope²)` off it.
        const m = md.kind === 'line' ? (z + md.slope * (rho - md.r0)) / (1 + md.slope * md.slope) : libm.atan2(z, rho - md.rc);
        return { theta: libm.atan2(y, x), rho, m };
    }

    /** `(ρ, z)` at `m`. */
    meridianAt(m: number): [number, number] {
        const md = this.meridian;
        return md.kind === 'line' ? [md.r0 + md.slope * m, m] : [md.rc + md.a * libm.cos(m), md.a * libm.sin(m)];
    }

    /**
     * `[m0, m1]` ended at a cone's apex where either end is within `band`
     * of it: past its apex a cone's form turns inside out, with its pole
     * inside the patch, and the kernel reads a pole only on a side of it
     * (ABC 00063008, 00063704). Unchanged for any other surface.
     */
    toApex(m0: number, m1: number, band: number): [number, number] {
        const md = this.meridian;
        if (md.kind !== 'line' || md.slope === 0) return [m0, m1];
        const apex = -md.r0 / md.slope;
        return Math.abs(apex - m0) <= band ? [apex, m1] : Math.abs(apex - m1) <= band ? [m0, apex] : [m0, m1];
    }

    /** The surface's point at its own parameters. */
    point(theta: number, m: number): Vec3 {
        const [rho, z] = this.meridianAt(m);
        const f = this.frame;
        return vec.add(vec.add(vec.add(f.o, vec.mul(f.x, rho * libm.cos(theta))), vec.mul(f.y, rho * libm.sin(theta))), vec.mul(f.z, z));
    }

    /**
     * The NURBS form over `θ ∈ u` and `m ∈ [m0, m1]` (a circle's as an
     * arc, `vArc`): degree 2 in `u`, 1 or 2 in `v`. A meridian control
     * within `poleTol` of the axis is put on it, so a pole's row of
     * controls is one point exactly.
     */
    nurbs(u: Arc, m0: number, m1: number, vArc: Arc | null, poleTol: number): ImportNurbsSurface {
        const U = arcNet(u);
        let mer: { rho: number; z: number; w: number }[];
        let knotsV: number[];
        if (this.meridian.kind === 'line') {
            mer = [m0, m1].map((m) => { const [rho, z] = this.meridianAt(m); return { rho, z, w: 1 }; });
            knotsV = [m0, m0, m1, m1];
        } else {
            const md = this.meridian;
            const net = arcNet(vArc!);
            mer = net.pts.map(([c, s], j) => ({ rho: md.rc + md.a * c, z: md.a * s, w: net.weights[j] }));
            knotsV = net.knots;
        }
        for (const q of mer) if (Math.abs(q.rho) <= poleTol) q.rho = 0;
        const f = this.frame;
        const controls: Vec3[] = [];
        const weights: number[] = [];
        for (let i = 0; i < U.pts.length; i++) {
            for (const q of mer) {
                const [cx, cy] = U.pts[i];
                controls.push(q.rho === 0
                    ? vec.add(f.o, vec.mul(f.z, q.z))
                    : vec.add(vec.add(vec.add(f.o, vec.mul(f.x, q.rho * cx)), vec.mul(f.y, q.rho * cy)), vec.mul(f.z, q.z)));
                weights.push(U.weights[i] * q.w);
            }
        }
        return { degreeU: 2, degreeV: this.meridian.kind === 'line' ? 1 : 2, countU: U.pts.length, countV: mer.length, controls, weights, knotsU: U.knots, knotsV };
    }
}

/**
 * A `CYLINDRICAL_SURFACE`, `CONICAL_SURFACE`, `SPHERICAL_SURFACE` or `TOROIDAL_SURFACE`, or `null` for another surface.
 * @internal
 */
export function revolvedSurface(g: StepGeometry, e: StepEntity, radiansPer: number): RevolvedSurface | null {
    const len = (k: number) => g.num(e.args[k]) * g.scale;
    switch (e.type) {
        case 'CYLINDRICAL_SURFACE':
            return new RevolvedSurface(e.type, g.frame(e.args[1]), { kind: 'line', r0: len(2), slope: 0 });
        case 'CONICAL_SURFACE': {
            const angle = g.num(e.args[3]) * radiansPer;
            if (!(Math.abs(angle) < QUARTER)) throw new StepUnsupported(e.type, sentences(say('step-why.semi-angle', { degrees: angle * 180 / Math.PI })));
            return new RevolvedSurface(e.type, g.frame(e.args[1]), { kind: 'line', r0: len(2), slope: libm.tan(angle) });
        }
        case 'SPHERICAL_SURFACE':
            return new RevolvedSurface(e.type, g.frame(e.args[1]), { kind: 'circle', rc: 0, a: len(2) });
        case 'TOROIDAL_SURFACE': {
            const R = len(2), r = len(3);
            // A spindle torus (its tube crossing its axis, R < r) is read as any: its faces lie where the tube's
            // circle is on the axis's near side; only one with no ring at all is not a torus.
            if (!(R > 0)) throw new StepUnsupported(e.type, sentences(say('step-why.torus-no-ring-radius')));
            return new RevolvedSurface(e.type, g.frame(e.args[1]), { kind: 'circle', rc: R, a: r });
        }
        default:
            return null;
    }
}

/**
 * A sphere's face that comes near a pole of the file's frame without
 * reaching it (NIST FTC 07's fillet corners lie 2 µm in from one, inside a
 * loose file tolerance), from points along its loops: the sphere taken
 * about an axis square to the face's middle direction instead, so its
 * poles are a quarter turn from the face's middle. The same surface; left
 * as it is when a point is at a pole (within `seen`) or the face reaches
 * 75° from its middle.
 * @internal
 */
export function sphereAwayFromPoles(s: RevolvedSurface, points: readonly Vec3[], poleTol: number, seen: number): RevolvedSurface {
    const rhos = points.map((p) => s.local(p).rho);
    if (!rhos.some((r) => r <= Math.max(poleTol, STEP_SPHERE_POLE_NEAR_REL * s.meridianScale)) || rhos.some((r) => r <= seen)) return s;
    const dirs = points.map((p) => vec.unit(vec.sub(p, s.frame.o)));
    const mid = vec.unit(dirs.reduce((a, d) => vec.add(a, d), [0, 0, 0] as Vec3));
    // Well within a quarter turn (75°), so the poles are clear of it.
    if (!dirs.every((d) => vec.dot(d, mid) > 0.25)) return s;
    // z square to the middle, x along it: the face about θ = 0 on the equator, the seam opposite.
    const other: Vec3 = Math.abs(mid[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const z = vec.unit(vec.cross(mid, other));
    return new RevolvedSurface(s.type, { o: s.frame.o, x: mid, y: vec.cross(z, mid), z }, s.meridian);
}

/**
 * A zone of a sphere (the belt between two parallel circles) whose circles
 * are not round the file's axis (ABC 0007 75830: a ball's foot between a
 * great circle through both poles and a smaller one beside it): the sphere
 * taken about the circles' own axis, where each is a circle of latitude.
 * `loops` holds each loop's arcs, `null` for a trim that is not one; `tol`
 * is how far off the axis a circle may lie. Left as it is when the face is
 * not such a zone or its circles are round the file's axis already.
 * @internal
 */
export function sphereAboutZone(s: RevolvedSurface, loops: readonly (readonly (ImportShellArc | null | undefined)[])[], tol: number): RevolvedSurface {
    const arcs = loops.flat();
    if (loops.length !== 2 || !arcs.length || !arcs.every((a): a is ImportShellArc => !!a && a.minor === undefined)) return s;
    const o = s.frame.o, r = s.meridianScale, z = vec.unit(arcs[0].normal), x = vec.unit(arcs[0].refAxis);
    const round = (w: Vec3) => arcs.every((a) => Math.hypot(...vec.cross(vec.unit(a.normal), w)) * r <= tol && Math.hypot(...vec.cross(vec.sub(a.center, o), w)) <= tol);
    if (round(s.frame.z) || !round(z)) return s;
    return new RevolvedSurface(s.type, { o, x, y: vec.cross(z, x), z }, s.meridian);
}

/**
 * A sphere's face one of whose trims runs through a pole of the file's
 * frame partway along (ABC 00068847: a quarter sphere beside a fillet,
 * its axis square to the edge both great circles end on): `θ` jumps half
 * a turn there, which no trim in `(θ, m)` follows. The same sphere, taken
 * about an axis its trims run clear of or end on:
 * one that makes each trim a meridian or a parallel where there is one,
 * which holds them exactly, else the one square to the face's middle that
 * they stay farthest from ({@link sphereAroundPoint}). Left as it is when
 * no trim runs through a pole, or the face is not on the inside of its
 * loops within a quarter turn of their middle.
 *
 * `runs` holds each trim's points along the face's loops and its arc when
 * it is one; `outward` says the loops run counter-clockwise seen from
 * outside the sphere; `near` is how close to a pole is at it.
 * @internal
 */
export function sphereOffThroughPoles(s: RevolvedSurface, runs: readonly SphereRun[], outward: boolean, near: number, seen: number): RevolvedSurface {
    const r = s.meridianScale, o = s.frame.o;
    if (!runs.some((q) => runsThroughPole(q, o, s.frame.z, r, near))) return s;
    const dirs = runs.map((q) => q.points.map((p) => vec.unit(vec.sub(p, o)))), all = dirs.flat();
    const sum = all.reduce((a, d) => vec.add(a, d), [0, 0, 0] as Vec3);
    if (!(Math.hypot(...sum) > UNIT_ZERO)) return s;
    const mid = vec.unit(sum);
    if (!all.every((d) => vec.dot(d, mid) * r >= -near)) return s;
    // The loops' turning about the middle: the face is the side of them the middle is on only when it agrees.
    const turning = dirs.reduce((a, run) => run.reduce((b, d, i) => (i ? b + vec.dot(vec.cross(run[i - 1], d), mid) : b), a), 0);
    if (!(outward ? turning > 0 : turning < 0)) return s;
    const about = (z: Vec3): RevolvedSurface => {
        const flat = vec.sub(mid, vec.mul(z, vec.dot(mid, z)));
        const other: Vec3 = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        // The face about θ = 0, the seam opposite.
        const x = Math.hypot(...flat) > UNIT_ZERO ? vec.unit(flat) : vec.unit(vec.cross(z, other));
        return new RevolvedSurface(s.type, { o, x, y: vec.cross(z, x), z }, s.meridian);
    };
    /** Neither pole of `z` lies inside the face: each is where a trim ends, or on the far side of the middle. */
    const outside = (z: Vec3) => ([z, vec.mul(z, -1)]).every((w) => vec.dot(w, mid) * r <= near || dirs.some((run) => Math.hypot(...vec.sub(run[0], w)) * r <= seen));
    const arcs = runs.flatMap((q) => (q.arc && q.arc.minor === undefined ? [q.arc] : []));
    if (arcs.length === runs.length) {
        const ends = dirs.map((run) => run[0]), normals = arcs.map((a) => vec.unit(a.normal));
        for (const z of [...ends, ...normals]) {
            const iso = arcs.every((a, k) => Math.hypot(...vec.cross(normals[k], z)) * r <= seen
                || (Math.abs(vec.dot(normals[k], z)) * r <= seen && Math.hypot(...vec.sub(a.center, o)) <= seen));
            if (iso && outside(z) && !runs.some((q) => runsThroughPole(q, o, z, r, near))) return about(z);
        }
    }
    return sphereAroundPoint(s, vec.add(o, vec.mul(mid, r)), runs.flatMap((q) => q.points), near) ?? s;
}

/**
 * One trim of a sphere's face, for {@link sphereOffThroughPoles}: points along it and its arc when it is one.
 * @internal
 */
export interface SphereRun { points: readonly Vec3[]; arc?: ImportShellArc }

/** Whether a trim passes within `near` of a pole (`o ± r·z`) other than where it ends. */
function runsThroughPole(q: SphereRun, o: Vec3, z: Vec3, r: number, near: number): boolean {
    const first = q.points[0], last = q.points[q.points.length - 1];
    return [r, -r].some((h) => {
        const pole = vec.add(o, vec.mul(z, h));
        if ([first, last].some((p) => Math.hypot(...vec.sub(p, pole)) <= 2 * near)) return false;
        const at = q.arc && q.arc.minor === undefined ? [...q.points, ...nearestOnArc(q.arc, pole)] : q.points;
        return at.some((p) => Math.hypot(...vec.sub(p, pole)) <= near);
    });
}

/** The point of a circular arc's circle nearest `p`, when it is on the arc. */
function nearestOnArc(a: ImportShellArc, p: Vec3): Vec3[] {
    const d = vec.sub(p, a.center), side = vec.cross(a.normal, a.refAxis);
    const x = vec.dot(d, a.refAxis), y = vec.dot(d, side), rho = hypot2(x, y);
    if (!(rho > 0)) return [];
    const turn = (libm.atan2(y, x) - a.startAngle) * Math.sign(a.sweepAngle);
    if (turn - 2 * Math.PI * Math.floor(turn / (2 * Math.PI)) > Math.abs(a.sweepAngle)) return [];
    return [vec.add(a.center, vec.add(vec.mul(a.refAxis, (a.radius * x) / rho), vec.mul(side, (a.radius * y) / rho)))];
}

/**
 * A sphere's face round a point of it, from points along its rim (a dome
 * cut by another surface, its top marked by a VERTEX_LOOP): the sphere
 * taken with that point on its equator (x), its poles square to it where
 * they are farthest from the rim, so the face lies clear of them and of
 * the seam opposite the point. Where the rim strays past a quarter turn
 * from the point or runs beside every such pole (a dome whose foot is a
 * great circle, ABC 00066202), the axis is any one both of whose ends lie
 * outside the face, farthest from its rim ({@link clearAxis}). `null` when
 * the rim passes within `seen` of every choice of pole.
 * @internal
 */
export function sphereAroundPoint(s: RevolvedSurface, point: Vec3, rim: readonly Vec3[], seen: number): RevolvedSurface | null {
    const x = vec.unit(vec.sub(point, s.frame.o));
    const dirs = rim.map((p) => vec.unit(vec.sub(p, s.frame.o)));
    const r = s.meridianScale;
    const other: Vec3 = Math.abs(x[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const a = vec.unit(vec.cross(x, other)), b = vec.cross(x, a);
    let z = a, best = -1;
    if (dirs.every((d) => vec.dot(d, x) * r > -seen)) {
        for (let k = 0; k < STEP_TRIM_SAMPLES; k++) {
            const w = (Math.PI * k) / STEP_TRIM_SAMPLES, c = vec.add(vec.mul(a, libm.cos(w)), vec.mul(b, libm.sin(w)));
            const clear = clearance(dirs, c);
            if (clear > best) { best = clear; z = c; }
        }
    }
    if (best < STEP_SPHERE_POLE_NEAR_REL) {
        const wide = clearAxis(x, a, b, dirs);
        if (wide && wide.clear > best) { best = wide.clear; z = wide.z; }
    }
    if (best * r <= seen) return null;
    const flat = vec.unit(vec.sub(x, vec.mul(z, vec.dot(x, z))));
    return new RevolvedSurface(s.type, { o: s.frame.o, x: flat, y: vec.cross(z, flat), z }, s.meridian);
}

/** How far (on the unit sphere) either end of the axis `z` is from the nearest of the chords joining `dirs` in order, and the last to the first. */
function clearance(dirs: readonly Vec3[], z: Vec3): number {
    let least = Infinity;
    for (let i = 0; i < dirs.length; i++) {
        const p = dirs[i], e = vec.sub(dirs[(i + 1) % dirs.length], p), len2 = vec.dot(e, e);
        for (const h of [1, -1]) {
            const d = vec.sub(vec.mul(z, h), p), t = len2 > 0 ? Math.min(1, Math.max(0, vec.dot(d, e) / len2)) : 0;
            least = Math.min(least, Math.hypot(...vec.sub(d, vec.mul(e, t))));
        }
    }
    return least;
}

/**
 * The axis farthest from a face's rim (`dirs`, its loop's points in
 * order) with neither end inside the face, which holds the direction `x`;
 * `a`, `b` complete its frame. Tried over a Fibonacci lattice of
 * directions; which side of the rim one is on is read in the
 * stereographic projection from the point opposite `x`, where the face is
 * the inside of its rim. `null` when every axis enters the face.
 */
function clearAxis(x: Vec3, a: Vec3, b: Vec3, dirs: readonly Vec3[]): { z: Vec3; clear: number } | null {
    const project = (d: Vec3): [number, number] => { const h = 1 + vec.dot(d, x); return [vec.dot(d, a) / h, vec.dot(d, b) / h]; };
    if (dirs.some((d) => 1 + vec.dot(d, x) <= UNIT_ZERO)) return null;
    const rim = dirs.map(project);
    const inside = (d: Vec3): boolean => {
        if (1 + vec.dot(d, x) <= UNIT_ZERO) return false;
        const [px, py] = project(d);
        let odd = false;
        for (let i = 0, j = rim.length - 1; i < rim.length; j = i++) {
            const [ax, ay] = rim[i], [bx, by] = rim[j];
            if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) odd = !odd;
        }
        return odd;
    };
    let found: { z: Vec3; clear: number } | null = null;
    // Half the sphere's directions: an axis is the same either way up.
    for (let k = 0; k < SPHERE_AXIS_TRIES; k++) {
        const h = (k + 0.5) / SPHERE_AXIS_TRIES, w = Math.sqrt(1 - h * h), t = k * GOLDEN_ANGLE;
        const z = vec.add(vec.mul(x, h), vec.add(vec.mul(a, w * libm.cos(t)), vec.mul(b, w * libm.sin(t))));
        const clear = clearance(dirs, z);
        if (found && clear <= found.clear) continue;
        if (inside(z) || inside(vec.mul(z, -1))) continue;
        found = { z, clear };
    }
    return found;
}
