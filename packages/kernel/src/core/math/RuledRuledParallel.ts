/**
 * Two ruled surfaces that lie on each other over an area, and two whose
 * rulings are all parallel (two cylinders' walls with one direction):
 * the cases `traceRuledIntersection` hands off before tracing.
 * @internal
 */
import { say, sentences } from '../messages/say';
import { Vector3 } from './linear';
import { type RailPairValue, projectToRailPair, railDerivative, railPairNormal, railPairPoint } from './RailPairSurface';
import { railPoint, railPairScale } from './RailPairScale';
import { railIsPoint } from './RailPairEval';
import { TOLERANCES } from './KernelTolerances';
import { FLOAT64_EPSILON } from './tolerances/basis';
import type {
    RuledIntersectionBranch,
    RuledIntersectionEnd,
    RuledIntersectionNode,
    RuledIntersectionResult,
    RuledPair,
} from './RuledRuledIntersection';
import { hypot2 } from './hypot';

const NEAR_TANGENT_SIN = TOLERANCES.ruledIntersectionNearTangentSin;
const PARAM_EPS = TOLERANCES.railSurfaceParam;
const ON_SURFACE_REL = TOLERANCES.railSurfaceIncidenceRel;
/** Polyline segments per cross-section curve in the parallel case. */
const SECTION_SEGMENTS = 256;

const rulingStart = (s: RailPairValue, u: number): Vector3 => railPoint(s.railA, u);
const rulingVector = (s: RailPairValue, u: number): Vector3 => railPoint(s.railB, u).sub(railPoint(s.railA, u));
const within = (x: number, pad: number): boolean => x >= -pad && x <= 1 + pad;
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

// ── Overlap ──────────────────────────────────────────────────────────

/**
 * Do the two surfaces lie on each other over an area?
 * @internal
 */
export function overlapPoint(pair: RuledPair): Vector3 | null {
    const tol = ON_SURFACE_REL * pair.scale;
    const found: { hits: number; at: Vector3 | null } = { hits: 0, at: null };
    const probe = (a: RailPairValue, b: RailPairValue): void => {
        for (const u of [0.1, 0.3, 0.5, 0.7, 0.9]) {
            for (const v of [0.1, 0.3, 0.5, 0.7, 0.9]) {
                const p = railPairPoint(a, u, v);
                const q = projectToRailPair(b, p);
                if (q.dist > tol) continue;
                if (railPairNormal(a, u, v).cross(railPairNormal(b, q.u, q.v)).length() >= NEAR_TANGENT_SIN) continue;
                found.hits++;
                found.at = found.at ?? p;
            }
        }
    };
    probe(pair.s1, pair.s2);
    probe(pair.s2, pair.s1);
    return found.hits >= 3 ? found.at : null;
}

// ── Parallel rulings ─────────────────────────────────────────────────

/**
 * The curve of two surfaces whose rulings are all parallel: one ruling
 * per crossing of their cross-sections.
 * @internal
 */
export function traceParallel(pair: RuledPair): RuledIntersectionResult {
    const { s1, s2, scale } = pair;
    const tol = ON_SURFACE_REL * scale;
    const d = rulingVector(s1, 0.5).normalize();
    const e1 = new Vector3(1, 0, 0);
    if (Math.abs(d.x) > Math.abs(d.y) && Math.abs(d.x) > Math.abs(d.z)) e1.set(0, 1, 0);
    e1.addScaledVector(d, -e1.dot(d)).normalize();
    const e2 = new Vector3().crossVectors(d, e1);
    const section = (s: RailPairValue, x: number): [number, number] => {
        const p = rulingStart(s, x);
        return [p.dot(e1), p.dot(e2)];
    };
    const sectionRate = (s: RailPairValue, x: number): [number, number] => {
        const r = railDerivative(s.railA, x);
        return [r.dot(e1), r.dot(e2)];
    };

    // Seeds: where the two cross-section polylines cross.
    const m = SECTION_SEGMENTS;
    const p1: Array<[number, number]> = [], p2: Array<[number, number]> = [];
    for (let i = 0; i <= m; i++) { p1.push(section(s1, i / m)); p2.push(section(s2, i / m)); }
    const roots: Array<{ u: number; s: number }> = [];
    for (let i = 0; i < m; i++) {
        // Indexed, not destructured: destructuring walks an iterator per pair.
        const ax = p1[i][0], ay = p1[i][1], rx = p1[i + 1][0] - ax, ry = p1[i + 1][1] - ay;
        for (let j = 0; j < m; j++) {
            const bx = p2[j][0], by = p2[j][1], ex = p2[j + 1][0] - bx, ey = p2[j + 1][1] - by;
            const det = rx * ey - ry * ex;
            if (det === 0) continue;
            const wx = bx - ax, wy = by - ay;
            const alpha = (wx * ey - wy * ex) / det;
            const beta = (wx * ry - wy * rx) / det;
            if (alpha < 0 || alpha > 1 || beta < 0 || beta > 1) continue;
            // Newton on `c₁(u) − c₂(s) = 0`.
            let u = (i + alpha) / m, s = (j + beta) / m;
            for (let it = 0; it < 40; it++) {
                const [c1x, c1y] = section(s1, u), [c2x, c2y] = section(s2, s);
                const fx = c1x - c2x, fy = c1y - c2y;
                const [r1x, r1y] = sectionRate(s1, u), [r2x, r2y] = sectionRate(s2, s);
                const jac = -r1x * r2y + r1y * r2x;
                if (jac === 0 || !Number.isFinite(jac)) break;
                const du = (fx * r2y - fy * r2x) / jac;
                const ds = (r1y * fx - r1x * fy) / jac;
                u += du;
                s += ds;
                if (Math.abs(du) + Math.abs(ds) <= 4 * FLOAT64_EPSILON) break;
            }
            const [c1x, c1y] = section(s1, u), [c2x, c2y] = section(s2, s);
            const ok = hypot2(c1x - c2x, c1y - c2y) <= tol;
            if (!ok || !within(u, PARAM_EPS) || !within(s, PARAM_EPS)) continue;
            u = clamp01(u);
            s = clamp01(s);
            if (pair.closed1 && u >= 1 - PARAM_EPS) u = 0;
            if (pair.closed2 && s >= 1 - PARAM_EPS) s = 0;
            if (roots.some((r) => Math.abs(r.u - u) <= PARAM_EPS && Math.abs(r.s - s) <= PARAM_EPS)) continue;
            // The two cross-sections must cross, not graze.
            const [r1x, r1y] = sectionRate(s1, u), [r2x, r2y] = sectionRate(s2, s);
            const speed = hypot2(r1x, r1y) * hypot2(r2x, r2y);
            if (!(speed > 0) || Math.abs(r1x * r2y - r1y * r2x) < NEAR_TANGENT_SIN * speed) {
                return {
                    kind: 'refused',
                    reason: 'near-tangent',
                    message: sentences(say('near-tangent#ruling')),
                    at: rulingStart(s1, u),
                };
            }
            roots.push({ u, s });
        }
    }
    roots.sort((a, b) => a.u - b.u || a.s - b.s);

    // Each crossing is one line; the branch is where the two segments overlap.
    const branches: RuledIntersectionBranch[] = [];
    for (const { u, s } of roots) {
        const a1 = rulingStart(s1, u).dot(d), b1 = railPoint(s1.railB, u).dot(d);
        const a2 = rulingStart(s2, s).dot(d), b2 = railPoint(s2.railB, s).dot(d);
        const lo1 = Math.min(a1, b1), hi1 = Math.max(a1, b1), lo2 = Math.min(a2, b2), hi2 = Math.max(a2, b2);
        const lo = Math.max(lo1, lo2), hi = Math.min(hi1, hi2);
        if (!(hi - lo > tol)) continue;
        const node = (h: number): RuledIntersectionNode => {
            const v = clamp01((h - a1) / (b1 - a1)), t = clamp01((h - a2) / (b2 - a2));
            return { u, v, s, t, point: railPairPoint(s1, u, v) };
        };
        const endAt = (h: number, low: boolean): RuledIntersectionEnd => {
            const first = low ? lo1 >= lo2 : hi1 <= hi2;
            const [a, b] = first ? [a1, b1] : [a2, b2];
            return { kind: 'rail', surface: first ? 0 : 1, rail: Math.abs(h - a) <= Math.abs(h - b) ? 'A' : 'B' };
        };
        branches.push({
            kind: 'ruling',
            nodes: [node(lo), node(hi)],
            hold: ['ruling'],
            closed: false,
            ends: [endAt(lo, true), endAt(hi, false)],
        });
    }
    return { kind: 'curves', branches, resolution: 0 };
}

/**
 * Do both surfaces have a rail collapsed to one point, the same point?
 * @internal
 */
export function commonApex(s1: RailPairValue, s2: RailPairValue): boolean {
    const apex = (s: RailPairValue): Vector3 | null =>
        railIsPoint(s.railA) ? s.railA.a : railIsPoint(s.railB) ? s.railB.a : null;
    const p = apex(s1), q = apex(s2);
    if (!p || !q) return false;
    return p.distanceTo(q) <= ON_SURFACE_REL * Math.max(railPairScale(s1), railPairScale(s2));
}
