/**
 * Closing a triangle mesh over the triangles its check leaves out.
 *
 * The oracle leaves out a triangle that has no area at its tolerance:
 * one with two corners nearer than the tolerance (a needle), or one
 * whose three corners lie along a line (a cap). Such a triangle carries
 * no surface, but it carries topology: the triangles around it meet
 * across it. Taking it out and nothing else leaves a slit there, because
 * the builder welds points at a band a thousand times finer than the
 * oracle's tolerance, so a closed source mesh comes in open.
 *
 * This pass does what the left-out triangle did for its neighbors:
 *
 * - a needle's two near corners become one point, in every face;
 * - a cap's middle corner is put on the long side it lies along, in the
 *   face on the other side of that side (which then carries four points,
 *   three of them in line, as the builder's triangulation expects). Caps
 *   that share a corner are one run of points along a line, and every
 *   kept side along that line takes the run's points between its ends.
 *
 * A face that loses its area to the first step is left out with the rest,
 * and a left-out face the first step leaves with an area is a face again.
 * @internal
 */
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import { PARAM_RESOLUTION } from '@commonplace-technologies/kernel/step-support';
import type { ImportDefinition, Vec3 } from '@commonplace-technologies/kernel/step-support';

type Face = ImportDefinition['faces'][number];

const exactKey = (p: Vec3): string => `${p[0]},${p[1]},${p[2]}`;
const cellKey = (p: Vec3, tol: number): string => `${Math.round(p[0] / tol)},${Math.round(p[1] / tol)},${Math.round(p[2] / tol)}`;
const dist = (a: Vec3, b: Vec3): number => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** How far `p` lies from the segment `a`–`b`, and where along it (0 at `a`, 1 at `b`). */
function offSegment(p: Vec3, a: Vec3, b: Vec3): { d: number; t: number } {
    const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    const t = l2 === 0 ? 0 : ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / l2;
    const q: Vec3 = [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t];
    return { d: dist(p, q), t };
}

/** `p` lies along the segment `a`–`b`, strictly between its ends: within `tol`, or within the builder's own share of the side's length. */
function onSegment(p: Vec3, a: Vec3, b: Vec3, tol: number): boolean {
    const off = offSegment(p, a, b);
    return off.t > 0 && off.t < 1 && off.d <= Math.max(tol, PARAM_RESOLUTION * dist(a, b));
}

/**
 * The corner of the triangle `t` that lies along the opposite side,
 * strictly between its ends (a cap), or -1. With `tol` 0 the test is the
 * builder's own share of the side's length.
 * @internal
 */
export function capCorner(t: readonly Vec3[], tol: number): number {
    const len = [dist(t[1], t[2]), dist(t[2], t[0]), dist(t[0], t[1])];
    const mid = len[0] >= len[1] && len[0] >= len[2] ? 0 : len[1] >= len[2] ? 1 : 2; // opposite the longest side
    return onSegment(t[mid], t[(mid + 1) % 3], t[(mid + 2) % 3], tol) ? mid : -1;
}

/** @internal */
export interface LeftOutClosure {
    /** The definition's faces without the left-out ones, closed over them. */
    faces: Face[];
    /** Left-out faces with two corners nearer than the tolerance, joined into one. */
    joined: number;
    /** Caps whose middle corner was put on the side it lies along. */
    split: number;
    /** Kept faces that lost their area to the joins and were left out too. */
    collapsed: number;
    /** The left-out faces (indices into the definition) that are faces again, their near corners joined. */
    restored: number[];
}

/**
 * The faces of `def` without those in `leftOut` (indices into
 * `def.faces`), closed over the left-out triangles. `tol` is the length
 * the oracle judged by (`oracleTolerance`), or 0 for triangles with no
 * area at all (only caps are closed over then). A left-out face with
 * holes is only left out.
 * @internal
 */
export function closeOverLeftOutTriangles(def: ImportDefinition, leftOut: ReadonlySet<number>, tol: number): LeftOutClosure {
    // Points that are one: union-find over exact positions, the first seen standing for its set.
    const parent = new Map<string, string>();
    const at = new Map<string, Vec3>();
    const find = (k: string): string => {
        let r = k;
        for (let p = parent.get(r); p !== undefined && p !== r; p = parent.get(r)) r = p;
        return r;
    };
    const note = (p: Vec3): string => {
        const k = exactKey(p);
        if (!at.has(k)) at.set(k, p);
        return k;
    };
    const order = new Map<string, number>();
    def.faces.forEach((f) => [f.outer, ...(f.holes ?? [])].forEach((l) => l.forEach((p) => {
        const k = note(p);
        if (!order.has(k)) order.set(k, order.size);
    })));
    const union = (a: string, b: string): void => {
        const ra = find(a), rb = find(b);
        if (ra === rb) return;
        if (order.get(ra)! < order.get(rb)!) parent.set(rb, ra); else parent.set(ra, rb);
    };

    // Needles: two corners of a left-out face nearer than the tolerance are one point.
    const plain = [...leftOut].filter((k) => def.faces[k] && !def.faces[k].holes?.length);
    let joined = 0;
    const hadJoin = new Set<number>();
    for (const k of plain) {
        const t = def.faces[k].outer;
        for (let i = 0; i < t.length; i++) {
            const a = t[i], b = t[(i + 1) % t.length];
            // As the oracle's loop check reads it (one cell of its grid), or plainly nearer than the tolerance.
            if (tol > 0 && (cellKey(a, tol) === cellKey(b, tol) || dist(a, b) < tol)) { union(exactKey(a), exactKey(b)); hadJoin.add(k); }
        }
        if (hadJoin.has(k)) joined++;
    }
    const rep = (p: Vec3): string => find(exactKey(p));

    // Caps: three corners in line. The corners of caps that share a corner are one run of points
    // along a line; a kept side between two points of a run takes the run's points between them.
    const run = new Map<string, string>();
    const runOf = (k: string): string => {
        let r = k;
        for (let p = run.get(r); p !== undefined && p !== r; p = run.get(r)) r = p;
        return r;
    };
    let split = 0;
    // A left-out face its joins leave with three or more corners and an area is a face again.
    const restored = new Set<number>();
    for (const k of plain) {
        const r: string[] = [];
        for (const q of def.faces[k].outer) { const x = rep(q); if (r[r.length - 1] !== x) r.push(x); }
        while (r.length > 1 && r[0] === r[r.length - 1]) r.pop();
        if (r.length < 3 || new Set(r).size !== r.length) continue;
        if (r.length > 3) { if (hadJoin.has(k)) restored.add(k); continue; }
        const p = r.map((x) => at.get(x)!);
        if (capCorner(p, tol) < 0) { if (hadJoin.has(k)) restored.add(k); continue; }
        for (const x of r) if (!run.has(x)) run.set(x, x);
        run.set(runOf(r[1]), runOf(r[0]));
        run.set(runOf(r[2]), runOf(r[0]));
        split++;
    }
    const members = new Map<string, string[]>();
    for (const k of run.keys()) {
        const r = runOf(k);
        if (!members.has(r)) members.set(r, []);
        members.get(r)!.push(k);
    }

    const faces: Face[] = [];
    let collapsed = 0;
    const closeLoop = (l: readonly Vec3[]): Vec3[] | null => {
        // Joined points, then the points put on each side, in order along it.
        const keys: string[] = [];
        for (const p of l) {
            const r = rep(p);
            if (keys.length === 0 || keys[keys.length - 1] !== r) keys.push(r);
        }
        while (keys.length > 1 && keys[0] === keys[keys.length - 1]) keys.pop();
        if (new Set(keys).size < 3 || new Set(keys).size !== keys.length) return null;
        const out: Vec3[] = [];
        for (let i = 0; i < keys.length; i++) {
            const a = keys[i], b = keys[(i + 1) % keys.length];
            out.push(at.get(a)!);
            if (!run.has(a) || !run.has(b) || runOf(a) !== runOf(b)) continue;
            const pa = at.get(a)!, pb = at.get(b)!;
            const along = members.get(runOf(a))!
                .filter((q) => !keys.includes(q) && onSegment(at.get(q)!, pa, pb, tol))
                .map((q) => ({ q, t: offSegment(at.get(q)!, pa, pb).t }));
            along.sort((x, y) => x.t - y.t);
            for (const { q } of along) out.push(at.get(q)!);
        }
        return out;
    };
    const touched = parent.size > 0 || run.size > 0;
    def.faces.forEach((f, k) => {
        if (leftOut.has(k) && !restored.has(k)) return;
        if (!touched) { faces.push(f); return; }
        const outer = closeLoop(f.outer);
        if (!outer) { collapsed++; return; }
        const holes = (f.holes ?? []).map(closeLoop).filter((h): h is Vec3[] => h !== null);
        const same = outer.length === f.outer.length && outer.every((p, i) => p === f.outer[i]) && holes.length === (f.holes?.length ?? 0)
            && holes.every((h, j) => h.length === f.holes![j].length && h.every((p, i) => p === f.holes![j][i]));
        faces.push(same ? f : { ...f, outer, ...(f.holes ? { holes } : {}) });
    });
    return { faces, joined, split, collapsed, restored: [...restored] };
}
