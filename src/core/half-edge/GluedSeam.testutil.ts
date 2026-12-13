/**
 * ADR-308 test models: sheets of flat and cylindrical faces whose seams
 * match only within a gap, written as mesh documents the way a paper-fit
 * writer would: each face on its own surface, each half-edge with its own
 * face's curve (a `trim-rim` in the face's (u, v) on a cylinder), twins
 * sharing their end vertices.
 */
type P3 = [number, number, number];
type V2 = [number, number];

const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: P3): P3 => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };

/**
 * A cylinder by its axis point, unit axis and radius.
 * @internal
 */
export interface TestCylinder { center: P3; axis: P3; radius: number }

/**
 * A face of a test sheet: its corners (vertex indices), on a plane or a cylinder.
 * @internal
 */
export interface TestFace { loop: number[]; cylinder?: TestCylinder }

/**
 * A trimmed-rail face on `s` through `pts` (counterclockwise seen from the
 * side the loop's front faces): its rails, padded past the points, and
 * each corner's (u, v), with u running so the loop is counterclockwise in
 * (u, v).
 */
function railPlan(pts: P3[], s: TestCylinder): { uv: V2[]; surface: object } {
    const a = s.axis, e1 = unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), e2 = cross(a, e1);
    let prev = 0;
    const tg = pts.map((p, i): V2 => {
        const q = sub(p, s.center);
        let t = Math.atan2(dot(q, e2), dot(q, e1));
        if (i > 0) { while (t - prev > Math.PI) t -= 2 * Math.PI; while (prev - t > Math.PI) t += 2 * Math.PI; }
        prev = t;
        return [t, dot(q, a)];
    });
    const ts = tg.map((x) => x[0]), gs = tg.map((x) => x[1]);
    const tMin = Math.min(...ts), tMax = Math.max(...ts), gMin = Math.min(...gs), gMax = Math.max(...gs);
    const tPad = 0.02, gPad = 0.02 * (gMax - gMin);
    const g0 = gMin - gPad, g1 = gMax + gPad, sweep = tMax - tMin + 2 * tPad;
    const area = (l: V2[]) => { let x = 0; for (let i = 0; i < l.length; i++) { const p = l[i], q = l[(i + 1) % l.length]; x += p[0] * q[1] - q[0] * p[1]; } return x / 2; };
    const flip = area(tg.map(([t, g]): V2 => [t, g])) < 0;
    const tStart = flip ? tMax + tPad : tMin - tPad, n: P3 = flip ? [-a[0], -a[1], -a[2]] : a;
    const ref: P3 = [0, 1, 2].map((i) => Math.cos(tStart) * e1[i] + Math.sin(tStart) * e2[i]) as P3;
    const uv = tg.map(([t, g]): V2 => [(flip ? tStart - t : t - tStart) / sweep, (g - g0) / (g1 - g0)]);
    const rail = (g: number) => ({ type: 'arc', center: [0, 1, 2].map((i) => s.center[i] + g * a[i]), normal: n, radius: s.radius, startAngle: 0, sweepAngle: sweep, refAxis: ref });
    return { uv, surface: { kind: 'trimmed-rail', railA: rail(g0), railB: rail(g1), sourceKind: 'ruled' } };
}

/**
 * Where `p` is nearest on the cylinder `s`.
 * @internal
 */
export function ontoCylinder(p: P3, s: TestCylinder): P3 {
    const q = sub(p, s.center), h = dot(q, s.axis);
    const r: P3 = [q[0] - h * s.axis[0], q[1] - h * s.axis[1], q[2] - h * s.axis[2]];
    const l = Math.hypot(...r);
    return [0, 1, 2].map((i) => s.center[i] + h * s.axis[i] + (s.radius * r[i]) / l) as P3;
}

/**
 * A mesh document of `faces` over `points`, every seam between two faces
 * glued at `gap` (none when `gap` is undefined). A cylinder face's curves
 * run through its corners moved onto its cylinder, so where a corner is
 * off the cylinder its curves end off the corner.
 * @internal
 */
export function gluedSheetDocument(points: P3[], faces: TestFace[], gap?: number): object {
    type HE = { id: string; vertex: string; twin?: string; next?: string; prev?: string; face?: string; curve?: object; glued?: { gap: number }; from: number; to: number };
    const hes: HE[] = [];
    const byKey = new Map<string, HE>();
    const outOf = new Map<number, string>();
    const surfaces: object[] = [];
    faces.forEach((f, fi) => {
        const n = f.loop.length;
        let uv: V2[] | null = null, host: object | null = null;
        if (f.cylinder) {
            const plan = railPlan(f.loop.map((v) => ontoCylinder(points[v], f.cylinder!)), f.cylinder);
            uv = plan.uv;
            const sfc = plan.surface as { railA: object; railB: object };
            host = { railA: sfc.railA, railB: sfc.railB };
            surfaces.push(plan.surface);
        } else surfaces.push({ kind: 'planar' });
        for (let j = 0; j < n; j++) {
            const a = f.loop[j], b = f.loop[(j + 1) % n];
            const curve = uv ? { type: 'trim-rim', host, uvCurve: { type: 'uv-line', start: uv[j], end: uv[(j + 1) % n] }, offset: 0 } : undefined;
            const h: HE = { id: `h${fi}_${j}`, vertex: `v${b}`, next: `h${fi}_${(j + 1) % n}`, prev: `h${fi}_${(j + n - 1) % n}`, face: `f${fi}`, ...(curve ? { curve } : {}), from: a, to: b };
            hes.push(h);
            byKey.set(`${a}>${b}`, h);
            outOf.set(a, h.id);
        }
    });
    const boundary: HE[] = [];
    for (const h of [...hes]) {
        if (h.twin) continue;
        const other = byKey.get(`${h.to}>${h.from}`);
        if (other && !other.twin) {
            h.twin = other.id; other.twin = h.id;
            if (gap !== undefined) h.glued = other.glued = { gap };
            continue;
        }
        const b: HE = { id: `b${h.id}`, vertex: `v${h.from}`, twin: h.id, ...(h.curve ? { curve: h.curve } : {}), from: h.to, to: h.from };
        h.twin = b.id;
        boundary.push(b);
    }
    const byId = new Map<string, HE>();
    for (const h of [...hes, ...boundary]) byId.set(h.id, h);
    for (const b of boundary) {
        let e = byId.get(b.twin!)!;
        for (let guard = 0; guard < 1000; guard++) {
            const p = byId.get(e.prev!)!, t = byId.get(p.twin!)!;
            if (!t.face) { b.next = t.id; t.prev = b.id; break; }
            e = t;
        }
    }
    const used = new Set(faces.flatMap((f) => f.loop));
    return {
        format: 'commonplace-kernel-mesh',
        formatVersion: '2026-05-06',
        mesh: {
            vertices: [...used].map((v) => ({ id: `v${v}`, position: points[v], halfEdge: outOf.get(v) })),
            halfEdges: [...hes, ...boundary].map(({ from: _f, to: _t, ...h }) => h),
            faces: faces.map((_, fi) => ({ id: `f${fi}`, outerLoop: `h${fi}_0`, innerLoops: [], surface: surfaces[fi] })),
        },
    };
}

/**
 * A flat sheet bent up into a quarter cylinder along a seam that is cut
 * into `segments` edges, the cylinder lifted `lift` off the plane so the
 * two sides of the seam are `lift` apart; the seam's corners sit halfway.
 * Faces: `f0` the flat part, `f1` the curved part.
 * @internal
 */
export function liftedBendSheet(lift: number, segments = 1, radius = 0.5): { points: P3[]; faces: TestFace[] } {
    const points: P3[] = [[0, 0, 0], [1, 0, 0]];
    const seam: number[] = [];
    for (let k = 0; k <= segments; k++) { seam.push(points.length); points.push([1 - k / segments, 1, lift / 2]); }
    const cyl: TestCylinder = { center: [0, 1, radius + lift], axis: [1, 0, 0], radius };
    const top0 = points.length; points.push([0, 1 + radius, radius + lift]);
    const top1 = points.length; points.push([1, 1 + radius, radius + lift]);
    return {
        points,
        faces: [
            { loop: [0, 1, ...seam] },
            { loop: [...seam.slice().reverse(), top1, top0], cylinder: cyl },
        ],
    };
}
