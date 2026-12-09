/** Sample models made here, in millimeters, so the app opens with something to cut. */
import type { TriMesh } from './mesh';

function grid(rows: number, cols: number, at: (i: number, j: number) => [number, number, number], wrap: boolean): { pos: number[]; tri: number[] } {
    const pos: number[] = [], tri: number[] = [];
    const nc = wrap ? cols : cols + 1;
    for (let i = 0; i <= rows; i++) for (let j = 0; j < nc; j++) pos.push(...at(i, j));
    const id = (i: number, j: number): number => i * nc + (j % nc);
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
        tri.push(id(i, j), id(i, j + 1), id(i + 1, j + 1), id(i, j), id(i + 1, j + 1), id(i + 1, j));
    }
    return { pos, tri };
}

export function box(w: number, d: number, h: number): TriMesh {
    const p = [[0, 0, 0], [w, 0, 0], [w, d, 0], [0, d, 0], [0, 0, h], [w, 0, h], [w, d, h], [0, d, h]].flat();
    const t = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
    return { pos: Float64Array.from(p), tri: Uint32Array.from(t) };
}

/** An open tube, its outside facing out. */
export function tube(r: number, h: number, segments = 32, rings = 4): TriMesh {
    const g = grid(rings, segments, (i, j) => {
        const a = (2 * Math.PI * j) / segments;
        return [r * Math.cos(a), r * Math.sin(a), (h * i) / rings];
    }, true);
    return { pos: Float64Array.from(g.pos), tri: Uint32Array.from(g.tri) };
}

/** A square tube twisted a quarter turn from bottom to top, with a bottom and a top. */
export function twistedBox(s: number, h: number, steps = 24, across = 6): TriMesh {
    const pos: number[] = [], tri: number[] = [];
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const ring = 4 * across;
    for (let i = 0; i <= steps; i++) {
        const a = (Math.PI / 2) * (i / steps), c = Math.cos(a), sn = Math.sin(a);
        for (let k = 0; k < 4; k++) for (let j = 0; j < across; j++) {
            const [x0, y0] = corners[k], [x1, y1] = corners[(k + 1) % 4], t = j / across;
            const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t;
            pos.push((s / 2) * (x * c - y * sn), (s / 2) * (x * sn + y * c), (h * i) / steps);
        }
    }
    for (let i = 0; i < steps; i++) for (let k = 0; k < ring; k++) {
        const a = ring * i + k, b = ring * i + ((k + 1) % ring), c2 = a + ring, d = b + ring;
        tri.push(a, b, d, a, d, c2);
    }
    // Caps: a fan from a center vertex on each end.
    const top = ring * steps, lo = pos.length / 3, hi = lo + 1;
    pos.push(0, 0, 0, 0, 0, h);
    for (let k = 0; k < ring; k++) tri.push(lo, (k + 1) % ring, k, hi, top + k, top + ((k + 1) % ring));
    return { pos: Float64Array.from(pos), tri: Uint32Array.from(tri) };
}

/** An egg: a sphere stretched along z, poles closed. */
export function egg(r: number, segments = 24, rings = 16): TriMesh {
    const pos: number[] = [0, 0, -r * 1.3];
    for (let i = 1; i < rings; i++) {
        const v = Math.PI * (i / rings) - Math.PI / 2;
        const rr = r * Math.cos(v) * (1 + 0.12 * Math.sin(v));
        for (let j = 0; j < segments; j++) {
            const a = (2 * Math.PI * j) / segments;
            pos.push(rr * Math.cos(a), rr * Math.sin(a), r * 1.3 * Math.sin(v));
        }
    }
    pos.push(0, 0, r * 1.3);
    const tri: number[] = [];
    const id = (i: number, j: number): number => 1 + (i - 1) * segments + (j % segments);
    for (let j = 0; j < segments; j++) tri.push(0, id(1, j + 1), id(1, j));
    for (let i = 1; i < rings - 1; i++) for (let j = 0; j < segments; j++) tri.push(id(i, j), id(i, j + 1), id(i + 1, j + 1), id(i, j), id(i + 1, j + 1), id(i + 1, j));
    const last = pos.length / 3 - 1;
    for (let j = 0; j < segments; j++) tri.push(last, id(rings - 1, j), id(rings - 1, j + 1));
    return { pos: Float64Array.from(pos), tri: Uint32Array.from(tri) };
}

export const SAMPLES: { name: string; make: () => TriMesh; parts: number }[] = [
    { name: 'Twisted box', make: () => twistedBox(120, 200), parts: 0 },
    { name: 'Egg', make: () => egg(80), parts: 10 },
    { name: 'Open tube', make: () => tube(60, 150), parts: 0 },
    { name: 'Box', make: () => box(120, 80, 60), parts: 0 },
];
