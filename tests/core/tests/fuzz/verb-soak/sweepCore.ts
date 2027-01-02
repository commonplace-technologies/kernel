/**
 * The verb fuzzer's second judge of a sweep along a polyline (`VerbFuzzer.ts`'s
 * grid sweep), by point membership (generalized winding number), from the
 * path and the profile alone.
 *
 * A square or circle swept centered along a polyline holds, whatever it
 * does at its corners, the core of every leg: the cylinder of the profile's
 * inscribed circle around the leg, between the planes where its corners'
 * miters can reach (or right up to a corner that turns back by more than a
 * right angle, where the sweep is built in pieces each carried past it),
 * and the ball of that radius about each corner, which the miter (or the
 * pieces filled out to it) holds. And it holds nothing far from the path: no point further
 * from every leg than the profile's corner reaches out at a miter. A sweep
 * whose run is shorter than its profile, or whose corner turns back, is
 * built in pieces and joined (a Boolean of its own pieces); a piece lost or
 * kept wrongly there breaks one of the two, where the volume bound the grid
 * sweep checks may not.
 * @internal
 */
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { ANGULAR_RESOLUTION } from '../../../../../packages/kernel/src/core/math/tolerances/basis';
import { RENDER_DEVIATION_REL } from '../../../../../packages/kernel/src/core/math/tolerances/halfEdge';
import { closedSoup, nearSurface, windingNumber } from './secondJudge';

type P3 = [number, number, number];

const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: P3) => Math.sqrt(dot(a, a));
const scale = (a: P3, k: number): P3 => [a[0] * k, a[1] * k, a[2] * k];
const add = (...vs: P3[]): P3 => vs.reduce((s, v) => [s[0] + v[0], s[1] + v[1], s[2] + v[2]], [0, 0, 0] as P3);

/** Mulberry32, a small seeded generator, so a failing case replays. */
function generator(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** How far a point is from the segment `a`–`b`. */
function fromSegment(p: P3, a: P3, b: P3): number {
    const d = sub(b, a);
    const t = Math.max(0, Math.min(1, dot(sub(p, a), d) / dot(d, d)));
    return len(sub(p, add(a, scale(d, t))));
}

/** The angle a path turns at a corner, from leg `u` to leg `v`. */
const turn = (u: P3, v: P3) => Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (len(u) * len(v)))));

/** Inside points this many to a leg, and outside points in all. */
const PER_LEG = 6;
const OUTSIDE = 24;
/** Only a corner turning less than this bounds how far its miter reaches (1/cos of half of it is at most 4). */
const MITER_LIMIT = 2 * Math.acos(0.25);
/** A corner turning back further than this (170°) folds its miter too thin to judge. */
const FILL_LIMIT = (170 * Math.PI) / 180;

/**
 * Where the grid sweep of a square (`circle` false) or circle of half-width
 * `half`, centered along the polyline `points`, broke the rules above.
 * @internal
 */
export function sweepCoreBreaks(mesh: HalfEdgeMesh, points: readonly P3[], half: number, circle: boolean, seed: number): string[] {
    const soup = closedSoup(mesh);
    if (soup.length === 0) return ['sweep: the step succeeded and left no solid'];
    const legs = points.slice(1).map((q, k) => sub(q, points[k]));
    const lo: P3 = [Infinity, Infinity, Infinity], hi: P3 = [-Infinity, -Infinity, -Infinity];
    for (const q of points) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
    const band = RENDER_DEVIATION_REL * Math.max(1, len(sub(hi, lo)) + 2 * half);
    const random = generator(seed);
    const out: string[] = [];
    const core = 0.7 * half;
    // Inside: the core of each leg, clear of where its corners' miters reach.
    for (let k = 0; k < legs.length; k++) {
        const l = len(legs[k]);
        const u = scale(legs[k], 1 / l);
        // A corner turning back by more than a right angle is built in pieces, each carried past it:
        // the core then runs right up to it. Otherwise a miter cuts the core as far as `core` tan(φ/2) from it.
        const reachAt = (phi: number) => (phi > Math.PI / 2 + ANGULAR_RESOLUTION ? 0 : core * Math.tan(phi / 2));
        const from = k === 0 ? 0 : reachAt(turn(legs[k - 1], legs[k]));
        const to = k === legs.length - 1 ? 0 : reachAt(turn(legs[k], legs[k + 1]));
        const margin = 0.05 * half;
        if (from + to + 2 * margin >= l) continue;
        const a: P3 = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        const e1 = scale(cross(u, a), 1 / len(cross(u, a)));
        const e2 = cross(u, e1);
        for (let i = 0; i < PER_LEG; i++) {
            const t = from + margin + random() * (l - from - to - 2 * margin);
            const angle = 2 * Math.PI * random(), rho = core * Math.sqrt(random());
            const p = add(points[k], scale(u, t), scale(e1, rho * Math.cos(angle)), scale(e2, rho * Math.sin(angle)));
            if (nearSurface(soup, p, band)) continue;
            if (windingNumber(soup, p) < 0.5) {
                out.push(`sweep: [${p.map((v) => v.toPrecision(6))}] lies in the core of leg ${k} (within ${core.toPrecision(3)} of its axis, clear of its corners' miters), and the result leaves it out`);
                break;
            }
        }
        if (out.length) return out;
    }
    // Inside: the ball of the profile's inscribed radius about each corner. A point of it beside neither
    // leg lies in the outer wedge of the turn, which a miter, or a piece filled out to the miter, holds.
    for (let k = 1; k < points.length - 1; k++) {
        if (turn(legs[k - 1], legs[k]) > FILL_LIMIT) continue;
        for (let i = 0, tries = 0; i < 2 * PER_LEG && tries < 40 * PER_LEG; tries++) {
            // Only the outer wedge, ahead of the leg coming in and behind the leg going out: the rest is a leg's core.
            const d: P3 = [random() - 0.5, random() - 0.5, random() - 0.5];
            if (dot(d, legs[k - 1]) <= 0 || dot(d, legs[k]) >= 0) continue;
            i++;
            const p = add(points[k], scale(d, (0.9 * half * Math.cbrt(random())) / Math.max(len(d), 1e-9)));
            if (nearSurface(soup, p, band)) continue;
            if (windingNumber(soup, p) < 0.5) return [`sweep: [${p.map((v) => v.toPrecision(6))}] lies within ${(0.9 * half).toPrecision(3)} of corner ${k}, outside its turn, which the sweep's miter holds, and the result leaves it out`];
        }
    }
    // Outside: far from every leg, past where any corner's miter reaches.
    const corners = legs.slice(1).map((v, k) => turn(legs[k], v));
    if (corners.some((phi) => phi > MITER_LIMIT)) return [];
    const corner = circle ? half : half * Math.SQRT2;
    const far = corner * Math.max(1, ...corners.map((phi) => 1 / Math.cos(phi / 2))) * 1.05 + band;
    for (let i = 0, tries = 0; i < OUTSIDE && tries < 20 * OUTSIDE; tries++) {
        const p: P3 = [0, 1, 2].map((k) => lo[k] - 2 * far + random() * (hi[k] - lo[k] + 4 * far)) as P3;
        if (points.slice(1).some((q, k) => fromSegment(p, points[k], q) < far)) continue;
        i++;
        if (windingNumber(soup, p) > 0.5) return [`sweep: [${p.map((v) => v.toPrecision(6))}] lies further than ${far.toPrecision(3)} from every leg, past any corner's miter, and the result holds it`];
    }
    return [];
}
