/**
 * Triangle meshes of known shapes for the STL tests, as an STL writer
 * would give them: corners rounded to single precision, outward facing.
 */
type P = [number, number, number];

/**
 * Corners of the triangles, nine numbers each, rounded to float32.
 * @internal
 */
export function corners(tris: P[][]): Float64Array {
    const out = new Float64Array(tris.length * 9);
    tris.forEach((t, i) => t.forEach((p, k) => p.forEach((x, j) => { out[i * 9 + k * 3 + j] = Math.fround(x); })));
    return out;
}

/** A grid surface (u, v) ↦ point, `nu × nv` quads split into two triangles; `closeU` wraps u. */
function grid(f: (u: number, v: number) => P, nu: number, nv: number, flip = false, wrapV = false): P[][] {
    const tris: P[][] = [];
    const at = (i: number, j: number) => f((i % nu) / nu, (wrapV ? j % nv : j) / nv);
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
        if (flip) tris.push([a, c, b], [a, d, c]); else tris.push([a, b, c], [a, c, d]);
    }
    return tris;
}

/** A fan of the circle of radius `r` at height `z` about +z (`up` faces +z). */
function disc(r: number, z: number, n: number, up: boolean): P[][] {
    const tris: P[][] = [];
    const at = (i: number): P => [r * Math.cos(2 * Math.PI * (i / n)), r * Math.sin(2 * Math.PI * (i / n)), z];
    for (let i = 1; i + 1 < n; i++) tris.push(up ? [at(0), at(i), at(i + 1)] : [at(0), at(i + 1), at(i)]);
    return tris;
}

/**
 * A closed cylinder about +z, radius `r`, from 0 to `h`, `n` segments round and `m` up.
 * @internal
 */
export function cylinder(r: number, h: number, n = 32, m = 1): P[][] {
    const wall = grid((u, v) => [r * Math.cos(2 * Math.PI * (u)), r * Math.sin(2 * Math.PI * (u)), h * v], n, m);
    return [...wall, ...disc(r, 0, n, false), ...disc(r, h, n, true)];
}

/**
 * A closed cone frustum about +z from radius `r0` at 0 to `r1` at `h`.
 * @internal
 */
export function frustum(r0: number, r1: number, h: number, n = 32): P[][] {
    const wall = grid((u, v) => { const r = r0 + (r1 - r0) * v; return [r * Math.cos(2 * Math.PI * (u)), r * Math.sin(2 * Math.PI * (u)), h * v]; }, n, 1);
    return [...wall, ...disc(r0, 0, n, false), ...disc(r1, h, n, true)];
}

/**
 * A sphere at the origin, `n` round and `m` pole to pole (poles as fans of thin quads' halves).
 * @internal
 */
export function sphere(r: number, n = 24, m = 12): P[][] {
    const f = (u: number, v: number): P => {
        const th = 2 * Math.PI * (u), ph = Math.PI * v - Math.PI / 2;
        return [r * Math.cos(ph) * Math.cos(th), r * Math.cos(ph) * Math.sin(th), r * Math.sin(ph)];
    };
    const tris: P[][] = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
        const a = f((i % n) / n, j / m), b = f(((i + 1) % n) / n, j / m), c = f(((i + 1) % n) / n, (j + 1) / m), d = f((i % n) / n, (j + 1) / m);
        if (j > 0) tris.push([a, b, c]);
        if (j < m - 1) tris.push([a, c, d]);
    }
    return tris.map((t) => t.map((p) => p.map((x) => (Math.abs(x) < 1e-12 ? 0 : x)) as P));
}

/**
 * A ring torus about +z.
 * @internal
 */
export function torus(R: number, r: number, n = 32, m = 16): P[][] {
    return grid((u, v) => {
        const th = 2 * Math.PI * (u), ph = 2 * Math.PI * v, w = R + r * Math.cos(ph);
        return [w * Math.cos(th), w * Math.sin(th), r * Math.sin(ph)];
    }, n, m, false, true);
}

/**
 * An axis-aligned box from `lo` to `hi`, each side two triangles.
 * @internal
 */
export function box(lo: P, hi: P): P[][] {
    const [x0, y0, z0] = lo, [x1, y1, z1] = hi;
    const q = (a: P, b: P, c: P, d: P): P[][] => [[a, b, c], [a, c, d]];
    return [
        ...q([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]),
        ...q([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]),
        ...q([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]),
        ...q([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]),
        ...q([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]),
        ...q([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]),
    ];
}

/**
 * A binary STL file of the triangles.
 * @internal
 */
export function binaryStl(tris: P[][]): Uint8Array {
    const buf = new ArrayBuffer(84 + 50 * tris.length);
    const dv = new DataView(buf);
    dv.setUint32(80, tris.length, true);
    tris.forEach((t, i) => t.forEach((p, k) => p.forEach((x, j) => dv.setFloat32(84 + i * 50 + 12 + k * 12 + j * 4, x, true))));
    return new Uint8Array(buf);
}
