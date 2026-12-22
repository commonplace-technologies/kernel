/**
 * The meshes of the paper specimen set
 * (https://github.com/commonplace-technologies/kernel/issues/662): closed-form
 * shapes as indexed triangle meshes, in meters, each wound so its
 * triangles face outward (counterclockwise seen from outside).
 * @internal
 */

export interface P { x: number; y: number; z: number }
export interface Mesh { points: P[]; triangles: [number, number, number][] }

/** A mesh under construction: points by index, triangles by corner indices. */
class Builder {
    readonly points: P[] = [];
    readonly triangles: [number, number, number][] = [];
    add(p: P): number { this.points.push(p); return this.points.length - 1; }
    tri(a: number, b: number, c: number): void { this.triangles.push([a, b, c]); }
    /** Two triangles over a quad a-b-c-d, counterclockwise. */
    quad(a: number, b: number, c: number, d: number): void { this.tri(a, b, c); this.tri(a, c, d); }
    /** Quads between two rows of equal length, `closed` joining the last to the first. */
    strip(lower: readonly number[], upper: readonly number[], closed: boolean): void {
        const n = lower.length, m = closed ? n : n - 1;
        for (let i = 0; i < m; i++) this.quad(lower[i], lower[(i + 1) % n], upper[(i + 1) % n], upper[i]);
    }
    /** A fan from a center over a ring, counterclockwise as given. */
    fan(center: number, ring: readonly number[]): void {
        for (let i = 0; i < ring.length; i++) this.tri(center, ring[i], ring[(i + 1) % ring.length]);
    }
    done(): Mesh { return { points: this.points, triangles: this.triangles }; }
}

const ring = (n: number, f: (t: number) => P): P[] => Array.from({ length: n }, (_, i) => f((2 * Math.PI * i) / n));

/** An open tube: radius `r`, height `h`, axis z, `n` sides, `rows` rows. */
export function tube(r: number, h: number, n = 72, rows = 6): Mesh {
    const b = new Builder();
    const rowsAt = Array.from({ length: rows + 1 }, (_, k) => ring(n, (t) => ({ x: r * Math.cos(t), y: r * Math.sin(t), z: (h * k) / rows })).map((p) => b.add(p)));
    for (let k = 0; k < rows; k++) b.strip(rowsAt[k], rowsAt[k + 1], true);
    return b.done();
}

/** An open cone frustum: radius `r0` at z = 0 to `r1` at z = `h`. */
export function frustum(r0: number, r1: number, h: number, n = 72, rows = 6): Mesh {
    const b = new Builder();
    const rowsAt = Array.from({ length: rows + 1 }, (_, k) => {
        const r = r0 + ((r1 - r0) * k) / rows;
        return ring(n, (t) => ({ x: r * Math.cos(t), y: r * Math.sin(t), z: (h * k) / rows })).map((p) => b.add(p));
    });
    for (let k = 0; k < rows; k++) b.strip(rowsAt[k], rowsAt[k + 1], true);
    return b.done();
}

/** A closed can: a tube with a flat lid and base, each a fan of triangles. */
export function can(r: number, h: number, n = 72, rows = 6): Mesh {
    const b = new Builder();
    const rowsAt = Array.from({ length: rows + 1 }, (_, k) => ring(n, (t) => ({ x: r * Math.cos(t), y: r * Math.sin(t), z: (h * k) / rows })).map((p) => b.add(p)));
    for (let k = 0; k < rows; k++) b.strip(rowsAt[k], rowsAt[k + 1], true);
    b.fan(b.add({ x: 0, y: 0, z: h }), rowsAt[rows]);
    b.fan(b.add({ x: 0, y: 0, z: 0 }), [...rowsAt[0]].reverse());
    return b.done();
}

/** A sphere of radius `r`: an icosahedron subdivided `levels` times, its corners pushed onto the sphere. */
export function sphere(r: number, levels = 3): Mesh {
    const t = (1 + Math.sqrt(5)) / 2;
    let pts: [number, number, number][] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
    let tris: [number, number, number][] = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    const unit = (p: [number, number, number]): [number, number, number] => { const l = Math.hypot(...p); return [p[0] / l, p[1] / l, p[2] / l]; };
    pts = pts.map(unit);
    for (let l = 0; l < levels; l++) {
        const mid = new Map<string, number>(), next: [number, number, number][] = [];
        const m = (a: number, b: number) => {
            const k = a < b ? `${a},${b}` : `${b},${a}`;
            let i = mid.get(k);
            if (i === undefined) { i = pts.length; pts.push(unit([(pts[a][0] + pts[b][0]) / 2, (pts[a][1] + pts[b][1]) / 2, (pts[a][2] + pts[b][2]) / 2])); mid.set(k, i); }
            return i;
        };
        for (const [a, b, c] of tris) { const ab = m(a, b), bc = m(b, c), ca = m(c, a); next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
        tris = next;
    }
    return { points: pts.map(([x, y, z]) => ({ x: r * x, y: r * y, z: r * z })), triangles: tris };
}

/** A hyperbolic paraboloid z = k (x² − y²) over a square of side `s`, `n` × `n` quads. */
export function saddle(s: number, k: number, n = 24): Mesh {
    const b = new Builder();
    const rows = Array.from({ length: n + 1 }, (_, j) => Array.from({ length: n + 1 }, (_, i) => {
        const x = s * (i / n - 0.5), y = s * (j / n - 0.5);
        return b.add({ x, y, z: k * (x * x - y * y) });
    }));
    for (let j = 0; j < n; j++) b.strip(rows[j], rows[j + 1], false);
    return b.done();
}

/**
 * A hyperbolic paraboloid z = k x y over a square of side `s`: its four
 * edges are straight lines, two opposite corners rise `k s² / 4` and the
 * other two fall as far, `n` × `n` quads.
 */
export function hypar(s: number, k: number, n = 24): Mesh {
    const m = saddle(s, 0, n);
    for (const p of m.points) p.z = k * p.x * p.y;
    return m;
}

/** A torus: tube radius `r` round a circle of radius `R` in the xy plane. */
export function torus(R: number, r: number, n = 64, m = 32): Mesh {
    const b = new Builder();
    const rows = Array.from({ length: m }, (_, j) => {
        const v = (2 * Math.PI * j) / m, rho = R + r * Math.cos(v), z = r * Math.sin(v);
        return ring(n, (u) => ({ x: rho * Math.cos(u), y: rho * Math.sin(u), z })).map((p) => b.add(p));
    });
    for (let j = 0; j < m; j++) b.strip(rows[j], rows[(j + 1) % m], true);
    return b.done();
}

/**
 * A closed block `a` × `a` × `h` (centered on the z axis, z from 0 to h)
 * with a round hole of radius `r` through it along z. The top and bottom
 * are strips from the hole's rim to the square outline, point for point
 * at the same angles; `n` (a multiple of 8) puts a point at each corner.
 */
export function holedBlock(a: number, h: number, r: number, n = 64, rows = 4): Mesh {
    if (n % 8 !== 0) throw new RangeError('holedBlock: n must be a multiple of 8');
    const b = new Builder(), half = a / 2;
    const angles = Array.from({ length: n }, (_, i) => (2 * Math.PI * i) / n);
    // The point of the square's outline on the ray at angle t.
    const square = (t: number) => { const c = Math.cos(t), s = Math.sin(t), k = half / Math.max(Math.abs(c), Math.abs(s)); return { x: k * c, y: k * s }; };
    const level = (z: number) => ({
        rim: angles.map((t) => b.add({ x: r * Math.cos(t), y: r * Math.sin(t), z })),
        out: angles.map((t) => { const q = square(t); return b.add({ x: q.x, y: q.y, z }); }),
    });
    const levels = Array.from({ length: rows + 1 }, (_, k) => level((h * k) / rows));
    // Outer walls face out, the bore faces in (toward the axis).
    for (let k = 0; k < rows; k++) {
        b.strip(levels[k].out, levels[k + 1].out, true);
        b.strip(levels[k + 1].rim, levels[k].rim, true);
    }
    // The lid faces up, the base down.
    b.strip(levels[rows].out, levels[rows].rim, true);
    b.strip(levels[0].rim, levels[0].out, true);
    return b.done();
}

/**
 * A closed bar of length `l` along x whose cross-section (in y, z) is a
 * `w` × `h` rectangle with a narrow rib `rw` wide and `rh` tall along the
 * middle of its top: the narrow feature.
 */
export function ribbedBar(l: number, w: number, h: number, rw: number, rh: number, cols = 4): Mesh {
    const b = new Builder();
    // The section, counterclockwise seen from +x.
    const sec: [number, number][] = [[-w / 2, 0], [w / 2, 0], [w / 2, h], [rw / 2, h], [rw / 2, h + rh], [-rw / 2, h + rh], [-rw / 2, h], [-w / 2, h]];
    const cuts = Array.from({ length: cols + 1 }, (_, k) => sec.map(([y, z]) => b.add({ x: (l * k) / cols - l / 2, y, z })));
    // Sides: each edge of the section swept along x, outward.
    for (let k = 0; k < cols; k++) {
        const s0 = cuts[k], s1 = cuts[k + 1];
        for (let i = 0; i < sec.length; i++) { const j = (i + 1) % sec.length; b.quad(s0[i], s0[j], s1[j], s1[i]); }
    }
    // End caps: the section split into its body and its rib, convex pieces fanned.
    const cap = (s: number[], flip: boolean) => {
        const body = [s[0], s[1], s[2], s[3], s[6], s[7]], rib = [s[6], s[3], s[4], s[5]];
        for (const poly of [body, rib]) {
            const q = flip ? [...poly].reverse() : poly;
            for (let i = 1; i + 1 < q.length; i++) b.tri(q[0], q[i], q[i + 1]);
        }
    };
    cap(cuts[cols], false);
    cap(cuts[0], true);
    return b.done();
}

/**
 * A tee: a main tube of radius `R` and length `l` along x, and a branch of
 * radius `r` (under `R`) along z rising to height `hb` above the axis,
 * open at its three ends. The seam where they meet is a saddle-shaped
 * space curve, sampled at `n` (a multiple of 4) points shared by both
 * tubes. Round the branch's foot, the main tube is a strip from that curve
 * to a rectangle in its unrolled (x, angle) plane, point for point along
 * rays; outside the rectangle, a regular grid.
 */
export function tee(R: number, l: number, r: number, hb: number, n = 48, rows = 6, footRows = 4): Mesh {
    if (n % 4 !== 0) throw new RangeError('tee: n must be a multiple of 4');
    const b = new Builder();
    // Main tube point at (x, alpha): alpha measured from +z toward +y.
    const main = (x: number, alpha: number): P => ({ x, y: R * Math.sin(alpha), z: R * Math.cos(alpha) });
    // The rectangle round the foot: x in [-xa, xa], alpha in [-aa, aa], with q points a side.
    const q = n / 4, xa = r * 1.35, aa = Math.asin(Math.min(1, (r * 1.35) / R));
    // Rectangle outline, counterclockwise in (x, alpha) from the corner (xa, -aa).
    const rect: [number, number][] = [];
    for (let i = 0; i < q; i++) rect.push([xa, -aa + (2 * aa * i) / q]);
    for (let i = 0; i < q; i++) rect.push([xa - (2 * xa * i) / q, aa]);
    for (let i = 0; i < q; i++) rect.push([-xa, aa - (2 * aa * i) / q]);
    for (let i = 0; i < q; i++) rect.push([-xa + (2 * xa * i) / q, -aa]);
    const rectIdx = rect.map(([x, al]) => b.add(main(x, al)));
    // The seam: for each rectangle point, the branch angle phi along its ray (in units scaled to the foot).
    // The seam seen from above is the branch's circle; each rectangle point is joined to the seam point on its ray in (x, y).
    const phis = rect.map(([x, al]) => Math.atan2(R * Math.sin(al), x));
    const seam = phis.map((phi) => b.add({ x: r * Math.cos(phi), y: r * Math.sin(phi), z: Math.sqrt(R * R - r * r * Math.sin(phi) ** 2) }));
    // Foot (main tube, facing away from its axis): rings from the rectangle in to the seam,
    // interpolated in (x, alpha) so each triangle stays close to the tube.
    let outer = rectIdx;
    for (let k = 1; k < footRows; k++) {
        const inner = rect.map(([x, al], i) => {
            const s = b.points[seam[i]], as = Math.atan2(s.y, s.z), f = k / footRows;
            return b.add(main(x + (s.x - x) * f, al + (as - al) * f));
        });
        b.strip(outer, inner, true);
        outer = inner;
    }
    b.strip(outer, seam, true);
    // Branch: rows from the seam up to the top ring, facing out from its axis.
    let prev = seam;
    for (let k = 1; k <= rows; k++) {
        const next = phis.map((phi, i) => {
            const zs = b.points[seam[i]].z, z = zs + ((hb - zs) * k) / rows;
            return b.add({ x: r * Math.cos(phi), y: r * Math.sin(phi), z });
        });
        b.strip(prev, next, true);
        prev = next;
    }
    // The rest of the main tube: a grid in (x, alpha) whose nodes include the rectangle's.
    // Columns: x from -l/2 to l/2, with the rectangle's x values among them.
    const dx = (2 * xa) / q, outside = Math.ceil((l / 2 - xa) / dx);
    const xs = Array.from({ length: q + 1 + 2 * outside }, (_, i) => -xa - outside * dx + i * dx);
    // Angles: the rectangle's alpha values, then on round the back.
    const da = (2 * aa) / q, back = Math.max(4, Math.ceil((2 * Math.PI - 2 * aa) / da));
    const alphas = [...Array.from({ length: q + 1 }, (_, i) => -aa + i * da), ...Array.from({ length: back - 1 }, (_, i) => aa + ((2 * Math.PI - 2 * aa) * (i + 1)) / back)];
    const na = alphas.length;
    // Reuse the rectangle's points where the grid meets them.
    const key = (i: number, j: number) => `${i},${j}`;
    const shared = new Map<string, number>();
    const i0 = outside, i1 = outside + q, j0 = 0, j1 = q;
    for (let t = 0; t < q; t++) {
        shared.set(key(i1, j0 + t), rectIdx[t]);
        shared.set(key(i1 - t, j1), rectIdx[q + t]);
        shared.set(key(i0, j1 - t), rectIdx[2 * q + t]);
        shared.set(key(i0 + t, j0), rectIdx[3 * q + t]);
    }
    const node = (i: number, j: number) => {
        const k = key(i, j % na);
        let v = shared.get(k);
        if (v === undefined) { v = b.add(main(xs[i], alphas[j % na])); shared.set(k, v); }
        return v;
    };
    for (let i = 0; i + 1 < xs.length; i++) {
        for (let j = 0; j < na; j++) {
            if (i >= i0 && i < i1 && j >= j0 && j < j1) continue; // the foot
            // Outward on the main tube: increasing x then increasing alpha is counterclockwise seen from outside.
            b.quad(node(i, j), node(i + 1, j), node(i + 1, j + 1), node(i, j + 1));
        }
    }
    return b.done();
}

/** Each directed edge used once and every edge by at most two triangles: a consistently wound surface. */
export function checkWinding(m: Mesh): string[] {
    const seen = new Set<string>(), problems: string[] = [];
    for (const [a, b, c] of m.triangles) {
        if (a === b || b === c || c === a) problems.push(`degenerate ${a},${b},${c}`);
        for (const [u, v] of [[a, b], [b, c], [c, a]]) {
            const k = `${u}>${v}`;
            if (seen.has(k)) problems.push(`edge ${k} used twice in one direction`);
            seen.add(k);
        }
    }
    return problems;
}
