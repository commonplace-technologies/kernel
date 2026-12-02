/**
 * ADR-004 Phase 3 — indexed curved quad meshes for the grain labeling's
 * tests and bench, with the
 * rail pairing of each quad scrambled from a seed.
 *
 * - a torus grid (every vertex has four quads: balanced);
 * - a saddle `z = (x² − y²) / s` over a square (open, balanced);
 * - a quad sphere: a cube's faces gridded and pushed onto the sphere
 *   (eight vertices with three quads: frustrated).
 */

/** @internal */
export interface QuadSoup {
    readonly name: string;
    readonly positions: Float64Array;
    readonly quads: Int32Array;
    readonly railPair: Uint8Array;
}

/** @internal */
export function seededRandom(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function scramble(count: number, seed: number): Uint8Array {
    const random = seededRandom(seed);
    return Uint8Array.from({ length: count }, () => (random() < 0.5 ? 0 : 1));
}

/**
 * A torus of `nu × nv` quads, radii 10 and 3, tilted off the axes.
 * @internal
 */
export function torusGrid(nu: number, nv: number, seed = 7): QuadSoup {
    const positions = new Float64Array(3 * nu * nv);
    const R = 10, r = 3, tilt = 0.4;
    for (let i = 0; i < nu; i++) {
        for (let j = 0; j < nv; j++) {
            const u = (2 * Math.PI * i) / nu, v = (2 * Math.PI * j) / nv;
            const x = (R + r * Math.cos(v)) * Math.cos(u);
            const y = (R + r * Math.cos(v)) * Math.sin(u);
            const z = r * Math.sin(v);
            const o = 3 * (i * nv + j);
            positions[o] = x;
            positions[o + 1] = y * Math.cos(tilt) - z * Math.sin(tilt);
            positions[o + 2] = y * Math.sin(tilt) + z * Math.cos(tilt) + 100;
        }
    }
    const quads = new Int32Array(4 * nu * nv);
    const at = (i: number, j: number): number => ((i + nu) % nu) * nv + ((j + nv) % nv);
    let q = 0;
    for (let i = 0; i < nu; i++) {
        for (let j = 0; j < nv; j++) {
            quads.set([at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)], 4 * q++);
        }
    }
    return { name: `torus ${nu}×${nv}`, positions, quads, railPair: scramble(nu * nv, seed) };
}

/**
 * A saddle of `nx × ny` quads over [−5, 5]², `z = (x² − y²) / 5`.
 * @internal
 */
export function saddleGrid(nx: number, ny: number, seed = 11): QuadSoup {
    const positions = new Float64Array(3 * (nx + 1) * (ny + 1));
    for (let i = 0; i <= nx; i++) {
        for (let j = 0; j <= ny; j++) {
            const x = -5 + (10 * i) / nx, y = -5 + (10 * j) / ny;
            const o = 3 * (i * (ny + 1) + j);
            positions[o] = x; positions[o + 1] = y; positions[o + 2] = (x * x - y * y) / 5;
        }
    }
    const quads = new Int32Array(4 * nx * ny);
    const at = (i: number, j: number): number => i * (ny + 1) + j;
    let q = 0;
    for (let i = 0; i < nx; i++) {
        for (let j = 0; j < ny; j++) quads.set([at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)], 4 * q++);
    }
    return { name: `saddle ${nx}×${ny}`, positions, quads, railPair: scramble(nx * ny, seed) };
}

/**
 * A unit-cube sphere of `6 k²` quads, radius 5.
 * @internal
 */
export function quadSphere(k: number, seed = 13): QuadSoup {
    const index = new Map<string, number>();
    const pos: number[] = [];
    const vertex = (p: [number, number, number]): number => {
        // Integer lattice key on the cube's surface, so shared cube edges weld.
        const key = p.map(c => Math.round(c * k)).join(',');
        const found = index.get(key);
        if (found !== undefined) return found;
        const len = Math.hypot(p[0], p[1], p[2]);
        pos.push((5 * p[0]) / len, (5 * p[1]) / len, (5 * p[2]) / len);
        index.set(key, pos.length / 3 - 1);
        return pos.length / 3 - 1;
    };
    const quads: number[] = [];
    // Each cube face: an axis, a sign, and two in-face axes ordered so the loop faces out.
    const faces: [number, number, number, number][] = [
        [0, 1, 1, 2], [0, -1, 2, 1], [1, 1, 2, 0], [1, -1, 0, 2], [2, 1, 0, 1], [2, -1, 1, 0],
    ];
    for (const [axis, sign, ua, va] of faces) {
        const point = (a: number, b: number): [number, number, number] => {
            const p: [number, number, number] = [0, 0, 0];
            p[axis] = sign; p[ua] = -1 + (2 * a) / k; p[va] = -1 + (2 * b) / k;
            return p;
        };
        for (let a = 0; a < k; a++) {
            for (let b = 0; b < k; b++) {
                quads.push(vertex(point(a, b)), vertex(point(a + 1, b)), vertex(point(a + 1, b + 1)), vertex(point(a, b + 1)));
            }
        }
    }
    return {
        name: `quad sphere 6×${k}²`,
        positions: Float64Array.from(pos),
        quads: Int32Array.from(quads),
        railPair: scramble(quads.length / 4, seed),
    };
}
