/**
 * Crease-pattern design aids as guides: lines a
 * person draws creases along, which the Line tool snaps to (their ends,
 * and where they cross each other and the sheet's edges). Pure geometry
 * through `kernelQuery()`: each aid answers guide segments in the mesh's
 * frame, every one in the plane of the face it is laid on and clipped to
 * that face; host code commits them as one undo step.
 *
 * - **Grids** on a face (`creaseGrid`): `square` (n × n), `box-pleat`
 *   (the square grid and its 45° diagonals through every grid point),
 *   `triangle` (three families 60° apart), and `22.5` (lines at every
 *   multiple of 22.5° through the corners, the mid-sides and the center of
 *   the face's square: the classic reference lines). The square is the
 *   face's bounding square, aligned with its longest side.
 * - **Sector bisectors** at a vertex (`sectorBisectors`): each angle
 *   between neighboring edges inside a face, halved.
 * - **Kawasaki completions** at a vertex (`kawasakiCompletions`): with an
 *   odd number of creases, where one more crease would make the alternate
 *   angles sum to 180° each (Kawasaki), one guide per sector it fits in.
 * - **Divisions** of an edge (`edgeDivisions`): lines across the face
 *   perpendicular to the edge at each `k / n` of it.
 *
 * @module
 */
import { say, sentences } from '../messages/say';
import type { KernelQuery, Point3 } from '../half-edge/KernelQuery';
import { CREASE_GUIDE_ANGLE, CREASE_GUIDE_PROBE_REL, FOLD_CHECK_DEGREES, FOLD_CONTACT_GAP, FOLD_SCALE_FLOOR } from '../math/tolerances/folding';
import { hypot3 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * A grid's pattern (see the module header).
 * @internal
 */
export type CreaseGridPattern = 'square' | 'box-pleat' | 'triangle' | '22.5';

/**
 * A guide segment, both ends in the mesh's frame.
 * @internal
 */
export type GuideSegment = readonly [Point3, Point3];

/**
 * Guides, or why there are none.
 * @internal
 */
export type CreaseGuidesResult =
    | { readonly ok: true; readonly segments: readonly GuideSegment[]; readonly normal: Point3 }
    | { readonly ok: false; readonly code: 'not-a-flat-face' | 'not-a-vertex' | 'not-an-edge' | 'no-guides'; readonly message: string };

type P2 = readonly [number, number];

/** A flat face in its own plane: the frame, the loops in it, its size. */
interface FacePlane {
    readonly origin: Point3;
    readonly u: Point3;
    readonly w: Point3;
    readonly normal: Point3;
    readonly loops: readonly (readonly P2[])[];
    readonly size: number;
}

const sub = (a: Point3, b: Point3): Point3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Point3, b: Point3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point3, b: Point3): Point3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Point3): Point3 => { const l = hypot3(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** `faceId` read as a plane, `u` along the side `along` names or its longest side. */
function facePlane(q: KernelQuery, faceId: string, along?: readonly [Point3, Point3]): FacePlane | null {
    const f = q.face(faceId);
    if (!f || !f.flat || !f.normal) return null;
    const loops3 = [f.outline, ...f.holes].map((l) => l.map((v) => q.position(v)!));
    if (loops3.some((l) => l.some((p) => !p))) return null;
    const outline = loops3[0];
    let u: Point3 | null = along ? unit(sub(along[1], along[0])) : null;
    if (!u) {
        let best = -1;
        outline.forEach((p, k) => {
            const d = sub(outline[(k + 1) % outline.length], p);
            const l = hypot3(d[0], d[1], d[2]);
            if (l > best) { best = l; u = unit(d); }
        });
    }
    const normal = f.normal;
    const w = cross(normal, u!);
    const origin = outline[0];
    const to2 = (p: Point3): P2 => { const d = sub(p, origin); return [dot(d, u!), dot(d, w)]; };
    const loops = loops3.map((l) => l.map(to2));
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (const [x, y] of loops[0]) { lo = [Math.min(lo[0], x), Math.min(lo[1], y)]; hi = [Math.max(hi[0], x), Math.max(hi[1], y)]; }
    return { origin, u: u!, w, normal, loops, size: Math.max(hi[0] - lo[0], hi[1] - lo[1]) };
}

const lift = (fp: FacePlane, p: P2): Point3 => [
    fp.origin[0] + p[0] * fp.u[0] + p[1] * fp.w[0],
    fp.origin[1] + p[0] * fp.u[1] + p[1] * fp.w[1],
    fp.origin[2] + p[0] * fp.u[2] + p[1] * fp.w[2],
];

/** Even-odd: whether `p` is inside the face's loops. */
function inside(loops: readonly (readonly P2[])[], p: P2): boolean {
    let odd = false;
    for (const loop of loops) {
        for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
            const a = loop[i], b = loop[j];
            if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) odd = !odd;
        }
    }
    return odd;
}

/**
 * The parts of the line through `p` along `d` (unit) inside the face,
 * as parameter intervals, each longer than `tol`; with `from`, only
 * `t ≥ from`.
 */
function clipLine(loops: readonly (readonly P2[])[], p: P2, d: P2, tol: number, from = -Infinity): [number, number][] {
    const ts: number[] = [];
    for (const loop of loops) {
        for (let k = 0; k < loop.length; k++) {
            const a = loop[k], b = loop[(k + 1) % loop.length];
            const e: P2 = [b[0] - a[0], b[1] - a[1]];
            const den = d[0] * e[1] - d[1] * e[0];
            if (den === 0) continue;
            const r: P2 = [a[0] - p[0], a[1] - p[1]];
            const t = (r[0] * e[1] - r[1] * e[0]) / den;
            const s = (r[0] * d[1] - r[1] * d[0]) / den;
            if (s >= 0 && s <= 1) ts.push(t);
        }
    }
    if (from > -Infinity) ts.push(from);
    ts.sort((x, y) => x - y);
    const out: [number, number][] = [];
    for (let k = 0; k + 1 < ts.length; k++) {
        const t0 = Math.max(ts[k], from), t1 = ts[k + 1];
        if (t1 - t0 <= tol) continue;
        const m = (t0 + t1) / 2;
        if (!inside(loops, [p[0] + m * d[0], p[1] + m * d[1]])) continue;
        const last = out[out.length - 1];
        if (last && t0 - last[1] <= tol) last[1] = t1; else out.push([t0, t1]);
    }
    return out;
}

/** Lines (point, unit direction), each once, clipped to the face and lifted. */
function clipAll(fp: FacePlane, lines: readonly { p: P2; d: P2 }[], tol: number, ray = false): GuideSegment[] {
    const seen = new Set<string>();
    const out: GuideSegment[] = [];
    for (const { p, d } of lines) {
        if (!ray) {
            // One line once: its direction mod π and its offset from the origin.
            let a = libm.atan2(d[1], d[0]);
            if (a < 0) a += Math.PI;
            if (a >= Math.PI - CREASE_GUIDE_ANGLE) a -= Math.PI;
            const n: P2 = [-libm.sin(a), libm.cos(a)];
            const key = `${Math.round(a * 1e6)},${Math.round((p[0] * n[0] + p[1] * n[1]) / tol)}`;
            if (seen.has(key)) continue;
            seen.add(key);
        }
        for (const [t0, t1] of clipLine(fp.loops, p, d, tol, ray ? 0 : -Infinity)) {
            out.push([lift(fp, [p[0] + t0 * d[0], p[1] + t0 * d[1]]), lift(fp, [p[0] + t1 * d[0], p[1] + t1 * d[1]])]);
        }
    }
    return out;
}

const refuse = (code: Extract<CreaseGuidesResult, { ok: false }>['code'], message: string): CreaseGuidesResult => ({ ok: false, code, message });
const done = (segments: GuideSegment[], normal: Point3): CreaseGuidesResult =>
    (segments.length ? { ok: true, segments, normal } : refuse('no-guides', sentences(say('creaseGuides/no-guides'))));

/**
 * A crease grid of `divisions` cells across the face `faceId`, in the
 * pattern given (see the module header).
 * @internal
 */
export function creaseGrid(q: KernelQuery, faceId: string, pattern: CreaseGridPattern, divisions: number): CreaseGuidesResult {
    const fp = facePlane(q, faceId);
    if (!fp) return refuse('not-a-flat-face', sentences(say('creaseGuides/not-a-flat-face#grid')));
    const n = Math.max(1, Math.floor(divisions));
    let lo = [Infinity, Infinity];
    for (const [x, y] of fp.loops[0]) lo = [Math.min(lo[0], x), Math.min(lo[1], y)];
    const s = fp.size, cell = s / n;
    const lines: { p: P2; d: P2 }[] = [];
    const along = (deg: number): P2 => [libm.cos((deg * Math.PI) / 180), libm.sin((deg * Math.PI) / 180)];
    if (pattern === 'square' || pattern === 'box-pleat') {
        // The grid's outer lines are the square's sides: not guides.
        for (let k = 1; k < n; k++) {
            lines.push({ p: [lo[0] + k * cell, lo[1]], d: [0, 1] }, { p: [lo[0], lo[1] + k * cell], d: [1, 0] });
        }
        if (pattern === 'box-pleat') {
            for (let k = -n; k <= n; k++) {
                lines.push({ p: [lo[0] + k * cell, lo[1]], d: along(45) }, { p: [lo[0] + k * cell, lo[1] + s], d: along(-45) });
            }
        }
    } else if (pattern === 'triangle') {
        // Three families 60° apart, each spaced a triangle's height.
        const h = (cell * Math.sqrt(3)) / 2;
        for (const deg of [0, 60, 120]) {
            const d = along(deg), nrm: P2 = [-d[1], d[0]];
            const reach = Math.ceil((2 * s) / h) + 1;
            for (let k = -reach; k <= reach; k++) lines.push({ p: [lo[0] + k * h * nrm[0], lo[1] + k * h * nrm[1]], d });
        }
    } else {
        const points: P2[] = [];
        for (const fx of [0, 0.5, 1]) for (const fy of [0, 0.5, 1]) points.push([lo[0] + fx * s, lo[1] + fy * s]);
        for (const p of points) for (let m = 0; m < 8; m++) lines.push({ p, d: along(m * 22.5) });
    }
    return done(clipAll(fp, lines, FOLD_CONTACT_GAP * Math.max(s, FOLD_SCALE_FLOOR)), fp.normal);
}

/** The edges round `vertexId`, as directions in the plane of a face at it, with the face after each. */
function fanAt(q: KernelQuery, vertexId: string): { fp: FacePlane; at: P2; spokes: { angle: number; after: string | null }[] } | null {
    const ring = q.vertexRing(vertexId)?.filter((m) => !m.wire);
    const p = q.position(vertexId);
    if (!ring?.length || !p) return null;
    const faceId = ring.find((m) => m.face)?.face ?? ring.find((m) => m.twinFace)?.twinFace;
    const fp = faceId ? facePlane(q, faceId) : null;
    if (!fp) return null;
    const d0 = sub(p, fp.origin);
    const at: P2 = [dot(d0, fp.u), dot(d0, fp.w)];
    const spokes = ring.map((m) => {
        const e = sub(q.position(m.to)!, p);
        return { angle: libm.atan2(dot(e, fp.w), dot(e, fp.u)), after: m.twinFace };
    });
    return { fp, at, spokes };
}

/** The face `faceId` as a plane sharing `fan`'s frame, so a ray from the vertex clips in it. */
function wedgeFace(q: KernelQuery, fan: { fp: FacePlane }, faceId: string): FacePlane | null {
    const f = facePlane(q, faceId);
    if (!f) return null;
    const to2 = (p: Point3): P2 => { const d = sub(p, fan.fp.origin); return [dot(d, fan.fp.u), dot(d, fan.fp.w)]; };
    const face = q.face(faceId)!;
    const loops = [face.outline, ...face.holes].map((l) => l.map((v) => to2(q.position(v)!)));
    return { ...fan.fp, loops };
}

/**
 * A guide halving each angle between neighboring edges at `vertexId`
 * that lies inside a face, from the vertex across that face.
 * @internal
 */
export function sectorBisectors(q: KernelQuery, vertexId: string): CreaseGuidesResult {
    const fan = fanAt(q, vertexId);
    if (!fan) return refuse('not-a-vertex', sentences(say('creaseGuides/not-a-vertex#bisectors')));
    const sorted = [...fan.spokes].sort((a, b) => a.angle - b.angle);
    const out: GuideSegment[] = [];
    sorted.forEach((s, k) => {
        const next = sorted[(k + 1) % sorted.length];
        let sweep = next.angle - s.angle;
        if (sweep <= 0) sweep += 2 * Math.PI;
        const mid = s.angle + sweep / 2;
        const d: P2 = [libm.cos(mid), libm.sin(mid)];
        const probe: P2 = [fan.at[0] + d[0] * CREASE_GUIDE_PROBE_REL * fan.fp.size, fan.at[1] + d[1] * CREASE_GUIDE_PROBE_REL * fan.fp.size];
        const face = [s.after, next.after].concat(sorted.map((x) => x.after)).find((id) => {
            const w = id ? wedgeFace(q, fan, id) : null;
            return w && inside(w.loops, probe);
        });
        const w = face ? wedgeFace(q, fan, face) : null;
        if (w) out.push(...clipAll(w, [{ p: fan.at, d }], FOLD_CONTACT_GAP * fan.fp.size, true).slice(0, 1));
    });
    return done(out, fan.fp.normal);
}

/**
 * Where one more crease at `vertexId` would make it satisfy Kawasaki
 * (alternate angles summing to 180°), when it has an odd number of
 * creases and faces all round: a guide from the vertex for each sector
 * the new crease fits inside.
 * @internal
 */
export function kawasakiCompletions(q: KernelQuery, vertexId: string): CreaseGuidesResult {
    const fan = fanAt(q, vertexId);
    if (!fan) return refuse('not-a-vertex', sentences(say('creaseGuides/not-a-vertex#kawasaki')));
    if (fan.spokes.some((s) => !s.after) || fan.spokes.length % 2 === 0) return refuse('no-guides', sentences(say('creaseGuides/no-guides#kawasaki')));
    const sorted = [...fan.spokes].sort((a, b) => a.angle - b.angle);
    const n = sorted.length;
    const theta = sorted.map((s, k) => {
        let t = sorted[(k + 1) % n].angle - s.angle;
        if (t <= 0) t += 2 * Math.PI;
        return t;
    });
    const margin = (FOLD_CHECK_DEGREES * Math.PI) / 180;
    const lines: { p: P2; d: P2 }[] = [];
    for (let k = 0; k < n; k++) {
        // Split sector k into x and θk − x; the new alternate sum is zero when
        // x = θk/2 + s_k (Σ_{i>k} s_i θ_i − Σ_{i<k} s_i θ_i) / 2, s_i = (−1)^i.
        let before = 0, after = 0;
        for (let i = 0; i < n; i++) {
            const s = i % 2 === 0 ? 1 : -1;
            if (i < k) before += s * theta[i];
            else if (i > k) after += s * theta[i];
        }
        const sk = k % 2 === 0 ? 1 : -1;
        const x = theta[k] / 2 + (sk * (after - before)) / 2;
        if (x <= margin || x >= theta[k] - margin) continue;
        const a = sorted[k].angle + x;
        lines.push({ p: fan.at, d: [libm.cos(a), libm.sin(a)] });
    }
    const out: GuideSegment[] = [];
    for (const line of lines) {
        const probe: P2 = [fan.at[0] + line.d[0] * CREASE_GUIDE_PROBE_REL * fan.fp.size, fan.at[1] + line.d[1] * CREASE_GUIDE_PROBE_REL * fan.fp.size];
        const face = fan.spokes.map((s) => s.after).find((id) => {
            const w = id ? wedgeFace(q, fan, id) : null;
            return w && inside(w.loops, probe);
        });
        const w = face ? wedgeFace(q, fan, face) : null;
        if (w) out.push(...clipAll(w, [line], FOLD_CONTACT_GAP * fan.fp.size, true).slice(0, 1));
    }
    return done(out, fan.fp.normal);
}

/**
 * Lines across the face beside `edgeId` (`faceId`, or the first face on
 * it), perpendicular to the edge, at each `k / parts` along it
 * (0 < k < parts).
 * @internal
 */
export function edgeDivisions(q: KernelQuery, edgeId: string, parts: number, faceId?: string): CreaseGuidesResult {
    const e = q.edge(edgeId);
    if (!e?.start || e.curve !== 'line') return refuse('not-an-edge', sentences(say('creaseGuides/not-an-edge')));
    const a = q.position(e.start)!, b = q.position(e.end)!;
    const face = faceId ?? e.faceIds[0];
    const fp = face ? facePlane(q, face, [a, b]) : null;
    if (!fp) return refuse('not-a-flat-face', sentences(say('creaseGuides/not-a-flat-face#divisions')));
    const n = Math.max(2, Math.floor(parts));
    const da = sub(a, fp.origin), db = sub(b, fp.origin);
    const a2: P2 = [dot(da, fp.u), dot(da, fp.w)], b2: P2 = [dot(db, fp.u), dot(db, fp.w)];
    const lines: { p: P2; d: P2 }[] = [];
    for (let k = 1; k < n; k++) {
        const t = k / n;
        lines.push({ p: [a2[0] + t * (b2[0] - a2[0]), a2[1] + t * (b2[1] - a2[1])], d: [0, 1] });
    }
    return done(clipAll(fp, lines, FOLD_CONTACT_GAP * fp.size), fp.normal);
}
