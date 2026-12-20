/**
 * Crease patterns for the fold fuzzer (`FoldFuzzer.ts`), each a planar
 * straight-line graph on a flat sheet in z = 0: points, the outline
 * (indices, counter-clockwise from +z), and the creases as segments
 * between points that cross nowhere else. {@link drawCreasePattern}
 * draws one the way a person does with the line tool.
 *
 * - **Miura-ori**: parallelogram panels, every vertex of four creases.
 * - **Waterbomb grid**: unit squares, each with both diagonals and its
 *   horizontal midline (a waterbomb base); vertices of four, six and eight
 *   creases, all flat-foldable.
 * - **Flat-foldable vertex**: one vertex of four or six creases at random
 *   sector angles that satisfy Kawasaki.
 * - **Line arrangement**: random straight lines across a rectangle, cut
 *   where they cross; vertices of four creases, generally not
 *   flat-foldable, so marks and branch choice meet patterns that lock.
 * @internal
 */
import { Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import type { HalfEdgeMesh, Vertex } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

/**
 * @internal
 */
export interface CreasePattern {
    readonly name: string;
    readonly points: readonly (readonly [number, number])[];
    /** Outline, counter-clockwise from +z, as point indices. */
    readonly outline: readonly number[];
    /** Creases, as point index pairs. */
    readonly creases: readonly (readonly [number, number])[];
}

/**
 * One pattern's operands, as the fuzzer draws them.
 * @internal
 */
export type PatternSpec =
    | { kind: 'miura'; nx: number; ny: number; shift: number }
    | { kind: 'waterbomb'; nx: number; ny: number }
    | { kind: 'vertex'; odd: readonly number[]; even: readonly number[] }
    | { kind: 'lines'; w: number; d: number; lines: readonly (readonly [number, number])[] };

/**
 * The pattern a spec names, or null when its operands make no clean pattern.
 * @internal
 */
export function creasePattern(spec: PatternSpec): CreasePattern | null {
    switch (spec.kind) {
        case 'miura': return miura(spec.nx, spec.ny, spec.shift);
        case 'waterbomb': return waterbomb(spec.nx, spec.ny);
        case 'vertex': return flatFoldableVertex(spec.odd, spec.even);
        case 'lines': return lineArrangement(spec.w, spec.d, spec.lines);
    }
}

/** Index of a point, adding it when new (points are compared exactly). */
function pointTable(): { points: [number, number][]; at: (x: number, y: number) => number } {
    const points: [number, number][] = [];
    const index = new Map<string, number>();
    return {
        points,
        at: (x, y) => {
            const key = `${x},${y}`;
            let i = index.get(key);
            if (i === undefined) { i = points.length; points.push([x, y]); index.set(key, i); }
            return i;
        },
    };
}

/** A rectangle's outline through every point on its sides, counter-clockwise from (0, 0). */
function rectangleOutline(points: readonly (readonly [number, number])[], w: number, d: number): number[] {
    const side = (i: number): [number, number] | null => {
        const [x, y] = points[i];
        if (y === 0) return [0, x];
        if (x === w) return [1, y];
        if (y === d) return [2, w - x];
        if (x === 0) return [3, d - y];
        return null;
    };
    return points
        .map((_, i) => ({ i, s: side(i) }))
        .filter((e): e is { i: number; s: [number, number] } => e.s !== null)
        .sort((a, b) => a.s[0] - b.s[0] || a.s[1] - b.s[1])
        .map((e) => e.i);
}

function miura(nx: number, ny: number, shift: number): CreasePattern {
    const { points, at } = pointTable();
    const p = (i: number, j: number) => at(i + (j % 2 === 1 ? shift : 0), j);
    for (let i = 0; i <= nx; i++) for (let j = 0; j <= ny; j++) p(i, j);
    const outline: number[] = [];
    for (let i = 0; i <= nx; i++) outline.push(p(i, 0));
    for (let j = 1; j <= ny; j++) outline.push(p(nx, j));
    for (let i = nx - 1; i >= 0; i--) outline.push(p(i, ny));
    for (let j = ny - 1; j >= 1; j--) outline.push(p(0, j));
    const creases: [number, number][] = [];
    for (let j = 1; j < ny; j++) for (let i = 0; i < nx; i++) creases.push([p(i, j), p(i + 1, j)]);
    for (let i = 1; i < nx; i++) for (let j = 0; j < ny; j++) creases.push([p(i, j), p(i, j + 1)]);
    return { name: `miura ${nx}×${ny} shift ${shift}`, points, outline, creases };
}

function waterbomb(nx: number, ny: number): CreasePattern {
    const { points, at } = pointTable();
    const creases: [number, number][] = [];
    const seen = new Set<string>();
    const add = (a: number, b: number) => {
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        if (a !== b && !seen.has(key)) { seen.add(key); creases.push([a, b]); }
    };
    // Every point first, so the outline holds the midline ends.
    for (let i = 0; i <= nx; i++) for (let j = 0; j <= ny; j++) at(i, j);
    for (let i = 0; i <= nx; i++) for (let j = 0; j < ny; j++) at(i, j + 0.5);
    for (let i = 0; i < nx; i++) {
        for (let j = 0; j < ny; j++) {
            const c = at(i + 0.5, j + 0.5);
            for (const [x, y] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]]) add(at(x, y), c);
            add(at(i, j + 0.5), c);
            add(c, at(i + 1, j + 0.5));
            // The cell's sides inside the sheet, each half of a vertical side.
            if (j > 0) add(at(i, j), at(i + 1, j));
            if (i > 0) { add(at(i, j), at(i, j + 0.5)); add(at(i, j + 0.5), at(i, j + 1)); }
        }
    }
    return { name: `waterbomb ${nx}×${ny}`, points, outline: rectangleOutline(points, nx, ny), creases };
}

/**
 * One vertex at the center of a 4 × 4 square: sectors alternate from
 * `odd` and `even`, each list scaled to sum to 180° (Kawasaki).
 */
function flatFoldableVertex(odd: readonly number[], even: readonly number[]): CreasePattern | null {
    const scale = (xs: readonly number[]) => { const s = xs.reduce((a, b) => a + b, 0); return xs.map((x) => (x * 180) / s); };
    const a = scale(odd), b = scale(even);
    const sectors = a.flatMap((x, k) => [x, b[k]]);
    if (sectors.some((s) => s < 10)) return null;
    const { points, at } = pointTable();
    const center = at(2, 2);
    let dir = 7; // degrees: off the square's corners and axes for most draws
    const ends: number[] = [];
    for (const s of sectors) {
        const t = (dir * Math.PI) / 180;
        const k = 2 / Math.max(Math.abs(Math.cos(t)), Math.abs(Math.sin(t)));
        const x = Math.min(4, Math.max(0, 2 + k * Math.cos(t))), y = Math.min(4, Math.max(0, 2 + k * Math.sin(t)));
        // Snap the end exactly onto the side it reaches.
        const sx = Math.abs(x - 4) < 1e-12 ? 4 : Math.abs(x) < 1e-12 ? 0 : x;
        const sy = Math.abs(y - 4) < 1e-12 ? 4 : Math.abs(y) < 1e-12 ? 0 : y;
        ends.push(at(sx, sy));
        dir += s;
    }
    for (const [x, y] of [[0, 0], [4, 0], [4, 4], [0, 4]]) at(x, y);
    if (new Set(ends).size !== ends.length) return null;
    return {
        name: `vertex ${sectors.map((s) => s.toFixed(1)).join('/')}`,
        points,
        outline: rectangleOutline(points, 4, 4),
        creases: ends.map((e) => [center, e] as [number, number]),
    };
}

/**
 * Lines across a `w × d` rectangle, each given by where it leaves the
 * outline: a position along the perimeter, 0–1 from (0, 0) counter-
 * clockwise. Cut where they cross; refused when two points come closer
 * than a twentieth of the sheet, or three lines meet.
 */
function lineArrangement(w: number, d: number, lines: readonly (readonly [number, number])[]): CreasePattern | null {
    const perimeter = 2 * (w + d);
    const onOutline = (t: number): [number, number] => {
        let s = (((t % 1) + 1) % 1) * perimeter;
        if (s < w) return [s, 0];
        s -= w;
        if (s < d) return [w, s];
        s -= d;
        if (s < w) return [w - s, d];
        return [0, d - (s - w)];
    };
    const segs = lines.map(([a, b]) => [onOutline(a), onOutline(b)] as const);
    const near = Math.min(w, d) / 20;
    // A line along a side, or too short, divides nothing.
    for (const [p, q] of segs) {
        if (Math.hypot(p[0] - q[0], p[1] - q[1]) < near) return null;
        if ((p[0] === q[0] && (p[0] === 0 || p[0] === w)) || (p[1] === q[1] && (p[1] === 0 || p[1] === d))) return null;
    }
    // Points along each line: its ends and its crossings, by parameter.
    const along: { t: number; p: [number, number] }[][] = segs.map(([p, q]) => [{ t: 0, p }, { t: 1, p: q }]);
    for (let i = 0; i < segs.length; i++) {
        for (let j = i + 1; j < segs.length; j++) {
            const [p, q] = segs[i], [r, s] = segs[j];
            const ux = q[0] - p[0], uy = q[1] - p[1], vx = s[0] - r[0], vy = s[1] - r[1];
            const den = ux * vy - uy * vx;
            if (Math.abs(den) < 1e-9) continue;
            const t = ((r[0] - p[0]) * vy - (r[1] - p[1]) * vx) / den;
            const u = ((r[0] - p[0]) * uy - (r[1] - p[1]) * ux) / den;
            if (t <= 0 || t >= 1 || u <= 0 || u >= 1) continue;
            const x: [number, number] = [p[0] + t * ux, p[1] + t * uy];
            along[i].push({ t, p: x });
            along[j].push({ t: u, p: x });
        }
    }
    const all = along.flatMap((ps) => ps.map((e) => e.p));
    for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) {
            const dd = Math.hypot(all[i][0] - all[j][0], all[i][1] - all[j][1]);
            if (dd > 0 && dd < near) return null;
        }
    }
    // A crossing too close to the outline makes a sliver panel.
    for (const ps of along) {
        for (const e of ps.slice(2)) {
            const [x, y] = e.p;
            if (Math.min(x, w - x, y, d - y) < near) return null;
        }
    }
    const { points, at } = pointTable();
    for (const [x, y] of [[0, 0], [w, 0], [w, d], [0, d]]) at(x, y);
    const creases: [number, number][] = [];
    const seen = new Set<string>();
    for (const ps of along) {
        ps.sort((a, b) => a.t - b.t);
        for (let k = 1; k < ps.length; k++) {
            const a = at(...ps[k - 1].p), b = at(...ps[k].p);
            const key = a < b ? `${a},${b}` : `${b},${a}`;
            // Three lines through one point, or one line drawn twice.
            if (a === b || seen.has(key)) return null;
            seen.add(key);
            creases.push([a, b]);
        }
    }
    // A crossing shared by three lines shows as a point of degree six.
    const degree = new Map<number, number>();
    for (const [a, b] of creases) { degree.set(a, (degree.get(a) ?? 0) + 1); degree.set(b, (degree.get(b) ?? 0) + 1); }
    if ([...degree.values()].some((n) => n > 4)) return null;
    return { name: `lines ${lines.length} on ${w}×${d}`, points, outline: rectangleOutline(points, w, d), creases };
}

/**
 * Draw `pattern` into `mesh` as a person draws it with the line tool: the
 * outline, then each crease, starting from the drawn ones outward so each
 * new crease starts on the sheet. Returns its vertices by point index.
 * @internal
 */
export function drawCreasePattern(mesh: HalfEdgeMesh, pattern: CreasePattern): Vertex[] {
    const vertices = pattern.points.map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    const { outline } = pattern;
    for (let i = 0; i < outline.length; i++) mesh.makeFaceEdge(vertices[outline[i]], vertices[outline[(i + 1) % outline.length]]);
    const drawn = new Set(outline);
    const left = [...pattern.creases];
    while (left.length > 0) {
        const k = left.findIndex(([a, b]) => drawn.has(a) || drawn.has(b));
        const [a, b] = left.splice(k < 0 ? 0 : k, 1)[0];
        // From the end already on the sheet.
        const [from, to] = drawn.has(a) ? [a, b] : [b, a];
        mesh.makeFaceEdge(vertices[from], vertices[to]);
        drawn.add(a);
        drawn.add(b);
    }
    return vertices;
}
