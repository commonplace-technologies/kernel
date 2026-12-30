/**
 * NURBS surfaces written with rhino3dm, for the `.3dm` import's tests
 * (no third-party fixture file is committed: ADR-067 D6). Coordinates in
 * millimeters; openNURBS knot lists (`count + order − 2` knots).
 */
import type { Rhino3dmModule } from './rhino3dmReader';
import { modernModule } from './rhino3dmModern';

/* eslint-disable @typescript-eslint/no-explicit-any -- rhino3dm's runtime API, typed only where the reader uses it */

/**
 * A homogeneous control point `[w·x, w·y, w·z, w]` as rhino3dm 9 takes it.
 * @internal
 */
export function cp4(p: readonly number[]): { X: number; Y: number; Z: number; W: number } {
    return { X: p[0], Y: p[1], Z: p[2], W: p[3] ?? 1 };
}

/**
 * A point `[x, y, z]` as rhino3dm 9 takes it.
 * @internal
 */
export function p3(p: readonly number[]): { X: number; Y: number; Z: number } {
    return { X: p[0], Y: p[1], Z: p[2] };
}

/**
 * A new file in millimeters with a 0.01 mm tolerance.
 * @internal
 */
export function newThreeDmFile(rh: any): any {
    const doc = new rh.File3dm();
    doc.settings.modelUnitSystem = rh.UnitSystem.Millimeters;
    doc.settings.modelAbsoluteTolerance = 0.01;
    return doc;
}

/**
 * Object attributes with a name.
 * @internal
 */
export function namedAttributes(rh: any, name: string): any {
    const a = new rh.ObjectAttributes();
    a.name = name;
    return a;
}

/**
 * A bump: `n × n` control points 1000 mm apart, the inner ones raised
 * 1000 mm, of the given order (degree + 1), clamped, uniform, with `w`
 * the weight of the control point (1, 1) (1: not rational).
 * @internal
 */
export function bumpSurface(rh: any, order: number, n = 4, w = 1): any {
    const ns = rh.NurbsSurface.create(3, w !== 1, order, order, n, n);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const inner = i > 0 && i < n - 1 && j > 0 && j < n - 1;
        const wt = i === 1 && j === 1 ? w : 1;
        // Weighted: (w·x, w·y, w·z, w).
        ns.points.setPoint(i, j, cp4([i * 1000 * wt, j * 1000 * wt, (inner ? 1000 : 0) * wt, wt]));
    }
    const spans = n - order + 1;
    const knots = [...Array(order - 1).fill(0), ...Array.from({ length: spans - 1 }, (_, k) => (k + 1) / spans), ...Array(order - 1).fill(1)];
    knots.forEach((k: number, i: number) => { ns.knotsU.set(i, k); ns.knotsV.set(i, k); });
    return ns;
}

/**
 * A bicubic band closed on itself in u, periodic knots: a tube 1500 mm tall.
 * @internal
 */
export function periodicBand(rh: any): any {
    const nu = 7, nv = 4;
    const ns = rh.NurbsSurface.create(3, false, 4, 4, nu, nv);
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const a = (2 * Math.PI * (i % 4)) / 4;
        ns.points.setPoint(i, j, cp4([1000 * Math.cos(a), 1000 * Math.sin(a), j * 500, 1]));
    }
    ns.knotsU.createPeriodicKnots(1);
    [0, 0, 0, 1, 1, 1].forEach((k: number, i: number) => ns.knotsV.set(i, k));
    return ns;
}

/**
 * A bicubic bump whose v = 0 side is one point: a pole.
 * @internal
 */
export function polarBump(rh: any): any {
    const ns = bumpSurface(rh, 4);
    for (let i = 0; i < 4; i++) ns.points.setPoint(i, 0, cp4([1500, 0, 0, 1]));
    return ns;
}

/**
 * The module, with every Brep made from a surface reported as openNURBS
 * reports a trimmed face: not a bare surface, and no copy of its face one
 * either. rhino3dm has no call that trims a surface, so this is how a test
 * reaches the trimmed case; the corpus run carries real trims.
 * @internal
 */
export function withSurfacesReportedTrimmed(rh: any): Rhino3dmModule {
    const m = modernModule(rh) as any;
    const pass = (t: any, k: PropertyKey) => { const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; };
    const face = (f: any) => new Proxy(f, {
        get: (t, k) => (k === 'duplicateFace' ? () => ({ isSurface: false, delete() { /* holds nothing */ } }) : pass(t, k)),
    });
    const brep = (b: any) => new Proxy(b, {
        get: (t, k) => {
            if (k === 'isSurface') return false;
            if (k === 'faces') return () => { const l = t.faces(); return { count: l.count, get: (i: number) => face(l.get(i)) }; };
            return pass(t, k);
        },
    });
    return new Proxy(m, {
        get: (t, k) => (k === 'Brep' ? { createFromSurface: (s: any) => brep(t.Brep.createFromSurface(s)) } : t[k]),
    }) as Rhino3dmModule;
}

/**
 * A Brep of one curved face that is really trimmed: a bicubic bump over
 * `[-1, 2]²` of its parameters, trimmed to `[0, 1]²` (its boundary four
 * iso-curves, its trims straight lines in `(u, v)`), in millimeters, the
 * trimmed part 3000 mm square.
 *
 * rhino3dm has no call that trims a surface, so the Brep is written as
 * openNURBS writes one and edited in its archive: `createFromSurface` of
 * the bump over `[0, 1]²`, then its surface swapped for the same
 * polynomial extended over `[-1, 2]²` (its knots and control points
 * rewritten in place, the same sizes), and its trims' iso flags cleared,
 * so the four trims lie inside the surface's domain and openNURBS reads
 * the face as trimmed (`isSurface` false). Nothing of a third party's
 * file is in it.
 * @internal
 */
export function trimmedBumpBrep(rh: any): any {
    // The bump over [0, 1]²: rows i (u), columns j (v), in millimeters.
    const small: number[][][] = [];
    for (let i = 0; i < 4; i++) {
        small.push([]);
        for (let j = 0; j < 4; j++) small[i].push([i * 1000, j * 1000, (i > 0 && i < 3 && j > 0 && j < 3 ? 1000 : 0) + 37 * i + 11 * j]);
    }
    // The same cubic in each direction over [-1, 2], by blossoming.
    const lerp = (p: number[], q: number[], t: number) => p.map((x, k) => x + (q[k] - x) * t);
    const blossom = (P: number[][], ts: number[]) => { let a = P; for (const t of ts) a = a.slice(0, -1).map((q, i) => lerp(q, a[i + 1], t)); return a[0]; };
    const args = [[-1, -1, -1], [-1, -1, 2], [-1, 2, 2], [2, 2, 2]];
    const inV = small.map((row) => args.map((t) => blossom(row, t)));
    const big = args.map((t) => [0, 1, 2, 3].map((j) => blossom(inV.map((r) => r[j]), t)));

    const ns = rh.NurbsSurface.create(3, false, 4, 4, 4, 4);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) ns.points.setPoint(i, j, cp4([...small[i][j], 1]));
    [0, 0, 0, 1, 1, 1].forEach((k, i) => { ns.knotsU.set(i, k); ns.knotsV.set(i, k); });
    const brep = rh.Brep.createFromSurface(ns);
    const enc = brep.encode();
    brep.delete();
    const bin = atob(enc.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const asBytes = (a: Float64Array | Int32Array) => new Uint8Array(a.buffer);
    const find = (pat: Uint8Array, from = 0) => {
        outer: for (let p = from; p + pat.length <= bytes.length; p++) {
            for (let k = 0; k < pat.length; k++) if (bytes[p + k] !== pat[k]) continue outer;
            return p;
        }
        return -1;
    };
    // The surface's control points, and its two knot vectors just before them.
    const cv = find(asBytes(new Float64Array(small.flat(2))));
    if (cv < 0) throw new Error('trimmedBumpBrep: the surface was not found in the archive');
    bytes.set(asBytes(new Float64Array(big.flat(2))), cv);
    const knots = asBytes(new Float64Array([0, 0, 0, 1, 1, 1]));
    const at: number[] = [];
    for (let p = find(knots); p >= 0 && p < cv; p = find(knots, p + 1)) at.push(p);
    for (const p of at.slice(-2)) bytes.set(asBytes(new Float64Array([-1, -1, -1, 2, 2, 2])), p);
    // Each trim's (type, iso, loop), in the trim table's order (S, E, N, W
    // sides): boundary, on a side of the domain, loop 0 → not iso.
    let from = cv;
    for (const iso of [4, 5, 6, 3]) {
        const p = find(asBytes(new Int32Array([1, iso, 0])), from);
        if (p < 0) throw new Error('trimmedBumpBrep: a trim was not found in the archive');
        bytes.set(asBytes(new Int32Array([1, 0, 0])), p);
        from = p + 12;
    }
    let out = '';
    for (const b of bytes) out += String.fromCharCode(b);
    return rh.CommonObject.decode({ ...enc, data: btoa(out) });
}
