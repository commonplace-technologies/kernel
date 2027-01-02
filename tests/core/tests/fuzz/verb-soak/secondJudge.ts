/**
 * A second judge of the verb fuzzer's Booleans, beside the validator: two
 * checks that read nothing the kernel computes about the result except its
 * surface triangles.
 *
 *   point membership   random points, and points just off each operand's
 *                      surface, classified against both operands and the
 *                      result by the generalized winding number (Jacobson,
 *                      Kavan and Sorkine-Hornung 2013): a point is inside
 *                      when the solid angles its triangles subtend, by the
 *                      Van Oosterom–Strackee formula, sum to more than half
 *                      a sphere. The result must hold exactly the points the
 *                      Boolean's truth table gives (A or B, A and not B,
 *                      A and B). A wrong solid cannot hide behind a right
 *                      volume: a piece moved, a face turned inside out, a
 *                      void filled.
 *   inclusion–exclusion V(A∪B) + V(A∩B) = V(A) + V(B), V(A−B) = V(A) − V(A∩B):
 *                      each Boolean is run a second time on copies as the
 *                      Boolean its identity needs (unite and subtract with
 *                      intersect, intersect with subtract), and the
 *                      kernel's volumes must keep it. The fuzzer's own check
 *                      (`booleanBounds`) holds a union only between its
 *                      larger operand and the sum of the two.
 *
 * The judge shares no code with the kernel's own classifiers (its ray
 * casting in `ExactSolidClassify.ts`, its winding numbers in
 * `VolumeClassifier.ts`): it reads only the render triangles
 * (`halfEdgeToMeshGL`) and the kernel's volume, so a fault in a classifier
 * cannot hide itself here.
 *
 * The winding number is used rather than casting one ray and counting its
 * crossings (the Jordan curve parity test) because it needs no care where
 * a ray grazes an edge or a vertex, and it reads an inverted shell as
 * −1: a face turned the wrong way out shows as a point missing.
 *
 * Points within `band` of any of the three surfaces are not judged: there
 * the triangles stand a chord away from the surface, and the kernel's
 * tolerances merge features. `band` is 1e-3 of the operands' box diagonal
 * (5e-3 when the result came from the fallback engine or faceted a curved
 * face: a 64-gon stands 1.2e-3 of its radius off the circle), so a fault
 * smaller than that is this judge's blind spot.
 * @internal
 */
import { halfEdgeToMeshGL, type MeshGLGridReport } from '../../../../../packages/kernel/src/core/half-edge/MeshGLConverter';
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { findSolidShells, solidPartOf } from '../../../../../packages/kernel/src/core/half-edge/DisjointShells';
import { computeSignedVolume } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { computeFaceSurfaceArea } from '../../../../../packages/kernel/src/core/half-edge/FaceArea';
import { BOOLEAN_VOLUME_BOUND_REL, RENDER_DEVIATION_REL } from '../../../../../packages/kernel/src/core/math/tolerances/halfEdge';
import { APPROXIMATION_REL } from '../../../../../packages/kernel/src/core/math/tolerances/basis';
import { intersect as combineIntersect, subtract as combineSubtract, unite as combineUnite } from '../../../../../packages/kernel/src/kernel';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/kernelApi';
import { FINE_SOUP } from './soupVolume';

/**
 * A Boolean the judge reads.
 * @internal
 */
export type JudgedBoolean = 'unite' | 'subtract' | 'intersect';

/**
 * A closed surface as float64 triangles: 9 numbers a triangle (a, b, c),
 * wound so the normal (b − a) × (c − a) points out.
 * @internal
 */
export type Soup = Float64Array;

const FOUR_PI = 4 * Math.PI;

/** Points judged: drawn at random in the operands' box, and as many again just off their surfaces. */
const POINTS = Number(process.env.FUZZ_JUDGE_POINTS) > 0 ? Number(process.env.FUZZ_JUDGE_POINTS) : 48;

/**
 * The closed shells of `mesh` as a soup (open sheets bound nothing); an empty soup when it holds none.
 * @internal
 */
export function closedSoup(mesh: HalfEdgeMesh): Soup {
    if (mesh.faces.size === 0) return new Float64Array(0);
    const split = findSolidShells(mesh);
    if (split.solids.length === 0) return new Float64Array(0);
    return faceSoup(split.hasSketch ? solidPartOf(mesh, split.solids) : mesh);
}

/**
 * `mesh`'s faces as float64 triangles at the fine sag, or only the faces
 * in `only`.
 * @internal
 */
export function faceSoup(part: HalfEdgeMesh, only?: ReadonlySet<string>): Soup {
    const report: MeshGLGridReport = { gridFaceIds: new Set() };
    const g = halfEdgeToMeshGL(part, 0, only, undefined, report, FINE_SOUP);
    const P = report.positions ?? Array.from(g.vertProperties);
    const n = report.positions ? 3 : g.numProp;
    const T = g.triVerts;
    const out = new Float64Array(T.length * 3);
    for (let i = 0; i < T.length; i++) {
        const v = T[i] * n;
        out[i * 3] = P[v]; out[i * 3 + 1] = P[v + 1]; out[i * 3 + 2] = P[v + 2];
    }
    return out;
}

/**
 * The generalized winding number of `soup` at `p`: 1 inside a closed
 * outward-wound surface, 0 outside, −1 inside one wound inward. Each
 * triangle adds its solid angle seen from `p` (Van Oosterom–Strackee:
 * tan(Ω/2) = a·(b×c) / (|a||b||c| + (a·b)|c| + (b·c)|a| + (c·a)|b|)).
 * @internal
 */
export function windingNumber(soup: Soup, p: readonly [number, number, number]): number {
    let sum = 0;
    for (let i = 0; i < soup.length; i += 9) {
        const ax = soup[i] - p[0], ay = soup[i + 1] - p[1], az = soup[i + 2] - p[2];
        const bx = soup[i + 3] - p[0], by = soup[i + 4] - p[1], bz = soup[i + 5] - p[2];
        const cx = soup[i + 6] - p[0], cy = soup[i + 7] - p[1], cz = soup[i + 8] - p[2];
        const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz), lc = Math.hypot(cx, cy, cz);
        const det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
        const den = la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy * ay + cz * az) * lb;
        sum += 2 * Math.atan2(det, den);
    }
    return sum / FOUR_PI;
}

/** Squared distance from `p` to triangle `i` of `soup` (Ericson, Real-Time Collision Detection §5.1.5, closest point on a triangle). */
function triangleDistance2(soup: Soup, i: number, p: readonly [number, number, number]): number {
    const ax = soup[i], ay = soup[i + 1], az = soup[i + 2];
    const abx = soup[i + 3] - ax, aby = soup[i + 4] - ay, abz = soup[i + 5] - az;
    const acx = soup[i + 6] - ax, acy = soup[i + 7] - ay, acz = soup[i + 8] - az;
    const apx = p[0] - ax, apy = p[1] - ay, apz = p[2] - az;
    const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
    const at = (u: number, v: number) => {
        const qx = ax + u * abx + v * acx - p[0], qy = ay + u * aby + v * acy - p[1], qz = az + u * abz + v * acz - p[2];
        return qx * qx + qy * qy + qz * qz;
    };
    if (d1 <= 0 && d2 <= 0) return at(0, 0);
    const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz;
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return at(1, 0);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
    const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz;
    const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) return at(0, 1);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
        const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return at(1 - w, w);
    }
    const s = 1 / (va + vb + vc);
    return at(vb * s, vc * s);
}

/**
 * `p` lies within `band` of a triangle of `soup`.
 * @internal
 */
export function nearSurface(soup: Soup, p: readonly [number, number, number], band: number): boolean {
    const b2 = band * band;
    for (let i = 0; i < soup.length; i += 9) {
        // A cheap box reject first: most triangles are far away.
        const x0 = Math.min(soup[i], soup[i + 3], soup[i + 6]) - band, x1 = Math.max(soup[i], soup[i + 3], soup[i + 6]) + band;
        if (p[0] < x0 || p[0] > x1) continue;
        const y0 = Math.min(soup[i + 1], soup[i + 4], soup[i + 7]) - band, y1 = Math.max(soup[i + 1], soup[i + 4], soup[i + 7]) + band;
        if (p[1] < y0 || p[1] > y1) continue;
        const z0 = Math.min(soup[i + 2], soup[i + 5], soup[i + 8]) - band, z1 = Math.max(soup[i + 2], soup[i + 5], soup[i + 8]) + band;
        if (p[2] < z0 || p[2] > z1) continue;
        if (triangleDistance2(soup, i, p) <= b2) return true;
    }
    return false;
}

const inside = (soup: Soup, p: readonly [number, number, number]) => windingNumber(soup, p) > 0.5;

/** A seeded generator (mulberry32), so a judged case replays. */
function judgeRandom(seed: number): () => number {
    let t0 = seed >>> 0;
    return () => {
        t0 = (t0 + 0x6d2b79f5) >>> 0;
        let t = t0;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function boxOf(soups: readonly Soup[]): { lo: number[]; hi: number[]; diagonal: number } | null {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const s of soups) {
        for (let i = 0; i < s.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], s[i + k]); hi[k] = Math.max(hi[k], s[i + k]); }
    }
    if (!(lo[0] <= hi[0])) return null;
    return { lo, hi, diagonal: Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) };
}

/** What the Boolean's truth table says about a point in A (`a`) and in B (`b`). */
const truth = (kind: JudgedBoolean, a: boolean, b: boolean) => (kind === 'unite' ? a || b : kind === 'subtract' ? a && !b : a && b);

/**
 * The points to judge: `POINTS` uniform in the operands' box (grown by a
 * tenth), and `POINTS` just off the operands' surfaces, a few bands out and
 * in from the centroid of a triangle drawn by area: where a missing, moved
 * or inverted face shows first.
 * @internal
 */
export function judgePoints(a: Soup, b: Soup, band: number, seed: number): [number, number, number][] {
    const box = boxOf([a, b]);
    if (!box) return [];
    const r = judgeRandom(seed);
    const out: [number, number, number][] = [];
    const grow = box.diagonal * 0.05;
    for (let i = 0; i < POINTS; i++) {
        out.push([0, 1, 2].map((k) => box.lo[k] - grow + r() * (box.hi[k] - box.lo[k] + 2 * grow)) as [number, number, number]);
    }
    const tris: { soup: Soup; i: number; area: number }[] = [];
    let total = 0;
    for (const soup of [a, b]) {
        for (let i = 0; i < soup.length; i += 9) {
            const ux = soup[i + 3] - soup[i], uy = soup[i + 4] - soup[i + 1], uz = soup[i + 5] - soup[i + 2];
            const vx = soup[i + 6] - soup[i], vy = soup[i + 7] - soup[i + 1], vz = soup[i + 8] - soup[i + 2];
            const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
            if (area > 0) { tris.push({ soup, i, area }); total += area; }
        }
    }
    if (total === 0) return out;
    for (let k = 0; k < POINTS; k++) {
        let pick = r() * total;
        const t = tris.find((x) => (pick -= x.area) <= 0) ?? tris[tris.length - 1];
        const s = t.soup, i = t.i;
        const ux = s[i + 3] - s[i], uy = s[i + 4] - s[i + 1], uz = s[i + 5] - s[i + 2];
        const vx = s[i + 6] - s[i], vy = s[i + 7] - s[i + 1], vz = s[i + 8] - s[i + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const nl = Math.hypot(nx, ny, nz);
        // A point drawn uniformly on the triangle (square-root method), then 3 bands out or in along its normal.
        const r1 = Math.sqrt(r()), r2 = r();
        const u = r1 * (1 - r2), v = r1 * r2;
        const off = (r() < 0.5 ? -3 : 3) * band / nl;
        out.push([s[i] + u * ux + v * vx + off * nx, s[i + 1] + u * uy + v * vy + off * ny, s[i + 2] + u * uz + v * vz + off * nz]);
    }
    return out;
}

/**
 * Where the result `r` of the Boolean `kind` of `a` and `b` holds a point
 * its truth table says it should not, or misses one it should: at most
 * three, as sentences.
 * @internal
 */
export function membershipBreaks(kind: JudgedBoolean, a: Soup, b: Soup, r: Soup, opts: { loose?: boolean; seed?: number; kept?: Soup } = {}): string[] {
    const box = boxOf([a, b]);
    if (!box || box.diagonal === 0) return [];
    const band = (opts.loose ? 5 : 1) * RENDER_DEVIATION_REL * box.diagonal;
    const out: string[] = [];
    for (const p of judgePoints(a, b, band, opts.seed ?? 1)) {
        if (nearSurface(a, p, band) || nearSurface(b, p, band) || nearSurface(r, p, band)) continue;
        // `kept`: solids the step leaves as they stand, so a point in one is in the result whatever A and B say.
        if (opts.kept && (nearSurface(opts.kept, p, band) || inside(opts.kept, p))) continue;
        const ina = inside(a, p), inb = inside(b, p);
        const want = truth(kind, ina, inb);
        const w = windingNumber(r, p);
        const has = w > 0.5;
        const where = `${ina ? 'in' : 'out of'} A, ${inb ? 'in' : 'out of'} B`;
        // A shell wound inward reads as outside, so a point in it is judged by its sign: no Boolean makes one.
        if (w < -0.5) out.push(`${kind} membership: a point ${where} is in a shell of the result turned inside out at (${p.map((x) => x.toPrecision(6)).join(', ')}), winding ${w.toFixed(3)}`);
        else if (has === want) continue;
        out.push(`${kind} membership: a point ${where} is ${has ? 'in' : 'missing from'} the result at (${p.map((x) => x.toPrecision(6)).join(', ')}), winding ${w.toFixed(3)}`);
        if (out.length >= 3) break;
    }
    return out;
}

/** The codes of a Boolean that found nothing to make: the partner then made nothing, of volume 0. */
const MADE_NOTHING = new Set(['empty-result', 'disjoint']);

/**
 * The kernel's volume of `mesh`'s closed shells.
 * @internal
 */
export function kernelVolume(mesh: HalfEdgeMesh): number {
    if (mesh.faces.size === 0) return 0;
    const split = findSolidShells(mesh);
    if (split.solids.length === 0) return 0;
    return computeSignedVolume(split.hasSketch ? solidPartOf(mesh, split.solids) : mesh);
}

const VERBS = { unite: combineUnite, subtract: combineSubtract, intersect: combineIntersect } as const;

/**
 * What the judge reads before a Boolean runs: both operands' soups and
 * volumes, and the partner Boolean its inclusion–exclusion identity needs,
 * run on copies.
 * @internal
 */
export interface JudgeBefore {
    kind: JudgedBoolean;
    a: Soup;
    b: Soup;
    va: number;
    vb: number;
    /** The partner Boolean: intersect for unite and subtract, subtract for intersect. */
    partner: { kind: JudgedBoolean; code: string; volume?: number; soup?: Soup; loose?: boolean };
    /** Surface band for volumes: the linear tolerance swept over both operands' area. */
    band: number;
    seed: number;
}

/**
 * Read the operands of the Boolean `kind` of `edited` and `other` before it
 * runs (it edits `edited` in place), and run its partner on copies.
 * @internal
 */
export async function judgeBefore(edited: HalfEdgeMesh, other: HalfEdgeMesh, kind: JudgedBoolean, seed: number): Promise<JudgeBefore> {
    const a = closedSoup(edited), b = closedSoup(other);
    const partnerKind: JudgedBoolean = kind === 'intersect' ? 'subtract' : 'intersect';
    const x = edited.clone();
    const r = await VERBS[partnerKind](meshVerbContext(x), { other: other.clone() });
    const v = r.value as { engine?: string; faceted?: number } | undefined;
    const code = r.ok ? 'ok' : r.error?.code ?? 'unknown';
    const partner = r.ok
        ? { kind: partnerKind, code, volume: kernelVolume(x), soup: closedSoup(x), loose: v?.engine === 'bsp' || v?.engine === 'refitted' || (v?.faceted ?? 0) > 0 }
        : MADE_NOTHING.has(code)
          ? { kind: partnerKind, code: 'ok', volume: 0, soup: new Float64Array(0), loose: false }
          : { kind: partnerKind, code };
    const box = boxOf([a, b]);
    let area = 0;
    for (const m of [edited, other]) for (const f of m.faces.values()) area += computeFaceSurfaceArea(m, f);
    return { kind, a, b, va: kernelVolume(edited), vb: kernelVolume(other), partner, band: APPROXIMATION_REL * (box?.diagonal ?? 0) * area, seed };
}

/**
 * The judge's verdict on the committed result `result` (the edited mesh):
 * point membership on it and on its partner, and the inclusion–exclusion
 * identity between their volumes. Empty when both hold.
 * @internal
 */
export function judgeAfter(before: JudgeBefore, result: HalfEdgeMesh, value: unknown): string[] {
    const v = value as { engine?: string; faceted?: number } | undefined;
    const faceted = (v?.faceted ?? 0) > 0;
    const loose = faceted || v?.engine === 'bsp' || v?.engine === 'refitted';
    const out = membershipBreaks(before.kind, before.a, before.b, closedSoup(result), { loose, seed: before.seed });
    const p = before.partner;
    if (p.code !== 'ok' || p.volume === undefined) return out;
    out.push(...membershipBreaks(p.kind, before.a, before.b, p.soup!, { loose: p.loose, seed: before.seed + 1 }));
    const vr = kernelVolume(result);
    const { va, vb } = before;
    // unite: V(A∪B) + V(A∩B) = V(A) + V(B); subtract: V(A−B) + V(A∩B) = V(A); intersect: V(A∩B) + V(A−B) = V(A).
    const lhs = vr + p.volume;
    const rhs = before.kind === 'unite' ? va + vb : va;
    const rel = faceted || p.loose ? Math.max(BOOLEAN_VOLUME_BOUND_REL, RENDER_DEVIATION_REL) : loose ? RENDER_DEVIATION_REL : APPROXIMATION_REL;
    const tol = Math.max(rel * Math.max(Math.abs(va), Math.abs(vb)), before.band);
    if (Math.abs(lhs - rhs) > tol) {
        const name = { unite: 'V(A∪B) + V(A∩B) ≠ V(A) + V(B)', subtract: 'V(A−B) + V(A∩B) ≠ V(A)', intersect: 'V(A∩B) + V(A−B) ≠ V(A)' }[before.kind];
        out.push(`${before.kind} inclusion–exclusion: ${name}: ${vr} + ${p.volume} vs ${rhs} (A ${va}, B ${vb})`);
    }
    return out;
}
