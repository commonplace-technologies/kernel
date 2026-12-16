/**
 * The net route: a face patterned for a woven fabric (or a lath
 * gridshell) whose yarns do not stretch but shear.
 *
 * A woven cloth laid on a curved surface keeps its yarn lengths and
 * changes only the angle between warp and weft: its yarns form a
 * Chebyshev net, every cell a rhombus of the same side. The flat pattern
 * is then the square grid itself: a point at net coordinates `(i, j)`
 * is cut at `(i h, j h)` on the straight grain. The cloth locks when the
 * angle between its yarns departs from square by its bias limit; past
 * that it wrinkles. How much a panel can cover before locking is bounded
 * by the curvature it holds (Hazzidakis: the integral of the Gaussian
 * curvature over a Chebyshev quad is the excess of its angles), so a face
 * that curves too much is cut into panels, each with its own net.
 *
 * - **Panels.** Bands across one family of the face's lines (a ruled
 *   face's rulings, a patch's iso-curves), equal in parameter, one more
 *   at a time until every panel's net covers it without locking.
 * - **Net.** Seeded at the panel's center by two yarns square to each
 *   other: the warp along the face's rulings (its stored grain), the weft
 *   across it, both geodesics stepped at chord `h`; every other node is
 *   the point on the surface at `h` from its two neighbors already
 *   placed (`chebyshevNode`). A cell whose yarns are
 *   past the bias limit is locked and covers nothing.
 * - **Pattern.** The panel's edge, located cell by cell in the net and
 *   carried to the square grid. Its long sides become seams (the same
 *   records as gores, `PieceSeams.ts`).
 * - **Laths.** Each net line's length within the panel: the cut list of a
 *   lath gridshell, whose laths are the yarns.
 *
 * Pure: nothing here edits the model, and every symbol is internal.
 */
import { radiansOperand } from '../deprecatedNames';
import { Vector2, Vector3 } from '../math/linear';
import type { Face } from '../half-edge/HalfEdgeMesh';
import type { MaterialSpec, SeamType } from './Material';
import { goreSeams, seamOptionsFor, type PieceSeams } from './PieceSeams';
import { bandSurfaceMap } from './StripSplit';
import { CENTRAL_DIFFERENCE_STEP, PARAM_RESOLUTION, RESOLUTION_REL } from '../math/tolerances/basis';

/**
 * Options of {@link fabricNet}: the caller's choices.
 * @internal
 */
export interface FabricNetOptions {
    /** The spacing of match marks along each seam, model length. */
    markSpacing: number;
    /** The family the panels run across (default: whichever needs fewer). */
    ruling?: 'u' | 'v';
    /** The seam to join panels with (default: the material's first). */
    seamType?: SeamType;
    /** The net's step, model length (default: an 8th of a panel's width or a 24th of the face's length, the smaller). */
    step?: number;
}

/**
 * One panel of the net route.
 * @internal
 */
export interface NetPanel {
    index: number;
    a0: number;
    a1: number;
    /** The panel's edge on the straight grain, counter-clockwise: warp along +y, weft along +x. */
    outline: Vector2[];
    seams: PieceSeams;
    /** The largest departure from square between the yarns over the panel's cells, radians. */
    maxShear: number;
    /** `maxShear` over the material's bias limit. */
    shearUse: number;
    /** Net nodes on the panel. */
    nodes: number;
    /** Each warp and weft line's length within the panel: a lath cut list. */
    laths: { warp: number[]; weft: number[] };
}

/**
 * A face patterned on the net route.
 * @internal
 */
export interface FabricNet {
    faceId: string;
    materialId: string;
    ruling: 'u' | 'v';
    step: number;
    panels: NetPanel[];
    /** Every panel covered by its net, within the bias limit. */
    withinLimits: boolean;
}

type Param = (a: number, b: number) => Vector3;

/** Newton iterations for one node. */
const NODE_ITERATIONS = 24;
/** How far past the panel (in its parameters) the net may grow, so the edge is covered. */
const OVERREACH = 0.25;
/** Samples along each side of a panel's edge. */
const EDGE_SAMPLES = 48;
/** The most panels a face is cut into. */
const MAX_PANELS = 32;
/** Default net steps along the face, at least. */
const DEFAULT_STEPS = 24;
/** Default net steps across a panel, at least. */
const PANEL_STEPS = 8;

/** `S` continued past `[0, 1]²` to first order, so a net can grow just past the panel. */
function extended(S: Param): Param {
    const h = CENTRAL_DIFFERENCE_STEP;
    return (a, b) => {
        const ca = Math.min(1, Math.max(0, a)), cb = Math.min(1, Math.max(0, b));
        const p = S(ca, cb);
        if (ca !== a) {
            const da = ca < 0.5 ? S(ca + h, cb).sub(S(ca, cb)) : S(ca, cb).sub(S(ca - h, cb));
            p.addScaledVector(da, (a - ca) / h);
        }
        if (cb !== b) {
            const db = cb < 0.5 ? S(ca, cb + h).sub(S(ca, cb)) : S(ca, cb).sub(S(ca, cb - h));
            p.addScaledVector(db, (b - cb) / h);
        }
        return p;
    };
}

function partials(S: Param, a: number, b: number): [Vector3, Vector3] {
    const h = CENTRAL_DIFFERENCE_STEP;
    return [
        S(a + h, b).sub(S(a - h, b)).divideScalar(2 * h),
        S(a, b + h).sub(S(a, b - h)).divideScalar(2 * h),
    ];
}

/**
 * The point on `S` at distance `h` from both `A` and `B`, near the
 * parameters `guess`: one node of a Chebyshev net from its two placed
 * neighbors. `null` when Newton does not settle.
 * @internal
 */
export function chebyshevNode(S: Param, A: Vector3, B: Vector3, h: number, guess: Vector2): { at: Vector3; uv: Vector2 } | null {
    const uv = guess.clone();
    const tol = h * RESOLUTION_REL;
    for (let k = 0; k < NODE_ITERATIONS; k++) {
        const P = S(uv.x, uv.y);
        const dA = P.clone().sub(A), dB = P.clone().sub(B);
        const f1 = 0.5 * (dA.lengthSq() - h * h), f2 = 0.5 * (dB.lengthSq() - h * h);
        if (Math.abs(f1) < tol * h && Math.abs(f2) < tol * h) return { at: P, uv };
        const [Su, Sv] = partials(S, uv.x, uv.y);
        const j11 = dA.dot(Su), j12 = dA.dot(Sv), j21 = dB.dot(Su), j22 = dB.dot(Sv);
        const det = j11 * j22 - j12 * j21;
        if (!(Math.abs(det) > 0)) return null;
        uv.x -= (j22 * f1 - j12 * f2) / det;
        uv.y -= (-j21 * f1 + j11 * f2) / det;
        if (!Number.isFinite(uv.x) || !Number.isFinite(uv.y)) return null;
    }
    return null;
}

/**
 * The next point of a geodesic stepped at chord `h`: from `P` (at
 * parameters `uv`), going on in the chord direction `t` (a unit vector),
 * the point on `S` at `h` from `P` in the plane of `t` and the surface
 * normal at `P`. `null` when Newton does not settle.
 */
function geodesicStep(S: Param, P: Vector3, uv: Vector2, t: Vector3, h: number, guess: Vector2): Vector2 | null {
    const [Su0, Sv0] = partials(S, uv.x, uv.y);
    const n = Su0.clone().cross(Sv0).normalize();
    const side = n.clone().cross(t).normalize();
    if (!(side.lengthSq() > 0)) return null;
    const x = guess.clone();
    const tol = h * RESOLUTION_REL;
    for (let k = 0; k < NODE_ITERATIONS; k++) {
        const d = S(x.x, x.y).sub(P);
        const f1 = 0.5 * (d.lengthSq() - h * h), f2 = d.dot(side);
        if (Math.abs(f1) < tol * h && Math.abs(f2) < tol && d.dot(t) > 0) return x;
        const [Su, Sv] = partials(S, x.x, x.y);
        const j11 = d.dot(Su), j12 = d.dot(Sv), j21 = side.dot(Su), j22 = side.dot(Sv);
        const det = j11 * j22 - j12 * j21;
        if (!(Math.abs(det) > 0)) return null;
        x.x -= (j22 * f1 - j12 * f2) / det;
        x.y -= (-j21 * f1 + j11 * f2) / det;
        if (!Number.isFinite(x.x) || !Number.isFinite(x.y)) return null;
    }
    return null;
}

/**
 * A seed yarn: a geodesic from `uv0` leaving in the tangent direction
 * `t0`, stepped at chord `h` while it stays within the panel's reach.
 */
function seedYarn(S: Param, uv0: Vector2, t0: Vector3, h: number): Node[] {
    const out: Node[] = [];
    let uv = uv0.clone(), P = S(uv.x, uv.y), t = t0.clone().normalize();
    // The first guess: the step in parameters that moves `h` along t0.
    const [Su, Sv] = partials(S, uv.x, uv.y);
    const g11 = Su.dot(Su), g12 = Su.dot(Sv), g22 = Sv.dot(Sv);
    const r1 = Su.dot(t), r2 = Sv.dot(t), det = g11 * g22 - g12 * g12;
    if (!(Math.abs(det) > 0)) return out;
    let duv = new Vector2((g22 * r1 - g12 * r2) / det, (-g12 * r1 + g11 * r2) / det).multiplyScalar(h);
    for (;;) {
        const next = geodesicStep(S, P, uv, t, h, uv.clone().add(duv));
        if (!next || !inReach(next)) break;
        const Q = S(next.x, next.y);
        out.push({ uv: next, at: Q });
        t = Q.clone().sub(P).normalize();
        duv = next.clone().sub(uv);
        uv = next;
        P = Q;
    }
    return out;
}

interface Node { uv: Vector2; at: Vector3 }

/** The net's nodes keyed `i,j`: `i` along the weft (parameter `a`), `j` along the warp (`b`). */
type Net = Map<string, Node>;
const key = (i: number, j: number) => `${i},${j}`;

/** The angle between a cell's yarns at its corner `(i, j)`, departure from square. */
function cellShear(net: Net, i: number, j: number, di: number, dj: number): number | null {
    const c = net.get(key(i, j)), a = net.get(key(i + di, j)), b = net.get(key(i, j + dj));
    if (!c || !a || !b) return null;
    const u = a.at.clone().sub(c.at), v = b.at.clone().sub(c.at);
    const cos = u.dot(v) / Math.max(u.length() * v.length(), Number.MIN_VALUE);
    return Math.abs(Math.PI / 2 - Math.acos(Math.max(-1, Math.min(1, cos))));
}

function inReach(uv: Vector2): boolean {
    return uv.x >= -OVERREACH && uv.x <= 1 + OVERREACH && uv.y >= -OVERREACH && uv.y <= 1 + OVERREACH;
}

/**
 * Grow a Chebyshev net of step `h` on `S` (a panel, parameters in
 * `[0, 1]²`) from its center, marking cells past `lock`, up to
 * the panel's reach. Returns the nodes and the locked cells (by their
 * lowest corner); a locked cell covers nothing.
 */
function growNet(S: Param, h: number, lock: number): { net: Net; locked: Set<string> } {
    const net: Net = new Map();
    const locked = new Set<string>();
    const seed = new Vector2(0.5, 0.5);
    net.set(key(0, 0), { uv: seed, at: S(seed.x, seed.y) });
    // The two seed yarns, square at the seed: the warp along b (the
    // face's rulings, its stored grain), the weft square to it in the
    // tangent plane; both geodesics, as a yarn laid straight runs.
    const [Sa, Sb] = partials(S, seed.x, seed.y);
    const warp = Sb.clone().normalize();
    const weft = Sa.clone().cross(Sb).cross(warp).normalize().negate();
    if (weft.dot(Sa) < 0) weft.negate();
    for (const sign of [1, -1] as const) {
        seedYarn(S, seed, warp.clone().multiplyScalar(sign), h).forEach((n, k) => net.set(key(0, sign * (k + 1)), n));
        seedYarn(S, seed, weft.clone().multiplyScalar(sign), h).forEach((n, k) => net.set(key(sign * (k + 1), 0), n));
    }
    // Each quadrant, outward: node (i, j) from (i − di, j) and (i, j − dj).
    for (const [di, dj] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
        for (let i = di; net.has(key(i, 0)); i += di) {
            for (let j = dj; net.has(key(0, j)); j += dj) {
                const A = net.get(key(i - di, j)), B = net.get(key(i, j - dj)), C = net.get(key(i - di, j - dj));
                if (!A || !B || !C) break;
                const guess = A.uv.clone().add(B.uv).sub(C.uv);
                const node = chebyshevNode(S, A.at, B.at, h, guess);
                if (!node || !inReach(node.uv) || node.at.distanceTo(C.at) < h * 0.5) break;
                net.set(key(i, j), node);
                const shear = cellShear(net, i - di, j - dj, di, dj);
                // Keyed by the cell's lowest corner, as `locate` reads cells.
                if (shear !== null && shear > lock) locked.add(key(Math.min(i, i - di), Math.min(j, j - dj)));
            }
        }
    }
    return { net, locked };
}

/** Where the parameter point `p` lies in the net: its square-grid place, or `null` when no unlocked cell holds it. */
function locate(net: Net, locked: ReadonlySet<string>, p: Vector2, h: number, cells: ReadonlyArray<[number, number]>): Vector2 | null {
    for (const [i, j] of cells) {
        if (locked.has(key(i, j))) continue;
        const q00 = net.get(key(i, j))!.uv, q10 = net.get(key(i + 1, j))!.uv;
        const q01 = net.get(key(i, j + 1))!.uv, q11 = net.get(key(i + 1, j + 1))!.uv;
        const st = inverseBilinear(p, q00, q10, q01, q11);
        if (st && st.x >= -PARAM_RESOLUTION && st.x <= 1 + PARAM_RESOLUTION && st.y >= -PARAM_RESOLUTION && st.y <= 1 + PARAM_RESOLUTION) {
            return new Vector2((i + st.x) * h, (j + st.y) * h);
        }
    }
    return null;
}

/** `(s, t)` with `p = bilinear(q00, q10, q01, q11; s, t)`, by Newton from the center; `null` if it does not settle. */
function inverseBilinear(p: Vector2, q00: Vector2, q10: Vector2, q01: Vector2, q11: Vector2): Vector2 | null {
    let s = 0.5, t = 0.5;
    for (let k = 0; k < 12; k++) {
        const x = q00.x * (1 - s) * (1 - t) + q10.x * s * (1 - t) + q01.x * (1 - s) * t + q11.x * s * t - p.x;
        const y = q00.y * (1 - s) * (1 - t) + q10.y * s * (1 - t) + q01.y * (1 - s) * t + q11.y * s * t - p.y;
        const xs = (q10.x - q00.x) * (1 - t) + (q11.x - q01.x) * t, xt = (q01.x - q00.x) * (1 - s) + (q11.x - q10.x) * s;
        const ys = (q10.y - q00.y) * (1 - t) + (q11.y - q01.y) * t, yt = (q01.y - q00.y) * (1 - s) + (q11.y - q10.y) * s;
        const det = xs * yt - xt * ys;
        if (!(Math.abs(det) > 0)) return null;
        s -= (yt * x - xt * y) / det;
        t -= (-ys * x + xs * y) / det;
        if (Math.abs(s) > 4 || Math.abs(t) > 4) return null;
    }
    return new Vector2(s, t);
}

function signedArea(loop: readonly Vector2[]): number {
    let a = 0;
    for (let i = 0; i < loop.length; i++) {
        const p = loop[i], q = loop[(i + 1) % loop.length];
        a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
}

/** One panel's net and pattern, or `null` when its net does not cover it within the lock. */
function netPanel(S: Param, a0: number, a1: number, h: number, lock: number) {
    const P = extended((s, t) => S(a0 + s * (a1 - a0), t));
    const { net, locked } = growNet(P, h, lock);
    const cells: Array<[number, number]> = [];
    for (const k of net.keys()) {
        const [i, j] = k.split(',').map(Number);
        if (net.has(key(i + 1, j)) && net.has(key(i, j + 1)) && net.has(key(i + 1, j + 1))) cells.push([i, j]);
    }
    // The panel's two long sides, bottom to top, carried to the grid.
    const side = (s: number): Vector2[] | null => {
        const out: Vector2[] = [];
        for (let k = 0; k <= EDGE_SAMPLES; k++) {
            const f = locate(net, locked, new Vector2(s, k / EDGE_SAMPLES), h, cells);
            if (!f) return null;
            out.push(f);
        }
        return out;
    };
    const left = side(0), right = side(1);
    if (!left || !right) return null;
    // The ends must be covered too.
    for (let k = 1; k < EDGE_SAMPLES; k++) {
        for (const t of [0, 1]) if (!locate(net, locked, new Vector2(k / EDGE_SAMPLES, t), h, cells)) return null;
    }
    // The shear over the cells the panel uses: those with a corner on it.
    const onPanel = (uv: Vector2) => uv.x >= 0 && uv.x <= 1 && uv.y >= 0 && uv.y <= 1;
    let maxShear = 0;
    for (const [i, j] of cells) {
        const corners = [key(i, j), key(i + 1, j), key(i, j + 1), key(i + 1, j + 1)].map((k) => net.get(k)!.uv);
        if (!corners.some(onPanel)) continue;
        for (const [ci, cj, di, dj] of [[i, j, 1, 1], [i + 1, j + 1, -1, -1]] as const) {
            const sh = cellShear(net, ci, cj, di, dj);
            if (sh !== null) maxShear = Math.max(maxShear, sh);
        }
    }
    // Laths: each net line's length over the nodes inside the panel.
    const inside = (n: Node) => onPanel(n.uv);
    const lines = (along: 'i' | 'j') => {
        const byLine = new Map<number, number>();
        for (const [k, n] of net) {
            if (!inside(n)) continue;
            const [i, j] = k.split(',').map(Number);
            const line = along === 'j' ? i : j;
            byLine.set(line, (byLine.get(line) ?? -1) + 1);
        }
        return [...byLine.entries()].sort((x, y) => x[0] - y[0]).map(([, steps]) => Math.max(0, steps) * h);
    };
    const nodes = [...net.values()].filter(inside).length;
    return { left, right, maxShear, nodes, laths: { warp: lines('j'), weft: lines('i') } };
}

/**
 * `face` patterned on the net route in `material` (which must have a bias
 * limit), with the caller's `options`. The reason, as a string, when it
 * cannot be: the material has no bias limit or no such seam, the face is
 * neither ruled nor a patch, or no panel count up to the cap covers it.
 * @internal
 */
export function fabricNet(face: Face, material: MaterialSpec, options: FabricNetOptions): FabricNet | string {
    if (!material.bias) return `Material ${material.id} has no bias limit: it is not cut on the net route.`;
    const lock = radiansOperand(material.bias, 'maxShearDegrees', 'maxShear')!;
    const seamOptions = seamOptionsFor(material, options.markSpacing, options.seamType);
    if (typeof seamOptions === 'string') return seamOptions;

    let best: FabricNet | null = null;
    for (const ruling of options.ruling ? [options.ruling] : (['u', 'v'] as const)) {
        const S = bandSurfaceMap(face, ruling);
        if (!S) continue;
        const across = S(0, 0.5).distanceTo(S(1, 0.5)), along = S(0.5, 0).distanceTo(S(0.5, 1));
        if (!(across > 0 && along > 0)) continue;
        for (let n = 1; n <= MAX_PANELS && (!best || n < best.panels.length); n++) {
            // The step: the caller's, or fine enough for a panel's width.
            const h = options.step ?? Math.min(across / n / PANEL_STEPS, along / DEFAULT_STEPS);
            const parts = [];
            for (let k = 0; k < n; k++) {
                const part = netPanel(S, k / n, (k + 1) / n, h, lock);
                if (!part) break;
                parts.push({ ...part, a0: k / n, a1: (k + 1) / n });
            }
            if (parts.length < n) continue;
            const gores = parts.map((p) => ({ loop: [...p.left, ...p.right.slice().reverse()], strain: { relative: 0, absolute: 0 }, sides: { a0: p.left, a1: p.right } }));
            const seams = goreSeams(face.id, gores, seamOptions);
            const panels: NetPanel[] = parts.map((p, k) => {
                const outline = gores[k].loop.map((x) => x.clone());
                if (signedArea(outline) < 0) outline.reverse();
                return {
                    index: k, a0: p.a0, a1: p.a1, outline, seams: seams[k],
                    maxShear: p.maxShear, shearUse: p.maxShear / lock, nodes: p.nodes, laths: p.laths,
                };
            });
            best = {
                faceId: face.id, materialId: material.id, ruling, step: h, panels,
                withinLimits: panels.every((p) => p.shearUse <= 1 && p.seams.cutPathSimple),
            };
            break;
        }
    }
    if (!best) return `Face ${face.id} cannot be covered by a woven net within ${MAX_PANELS} panels: it is neither ruled nor a patch, or curves past the material's bias limit.`;
    return best;
}
