/**
 * Booleans at architectural scale: the exact engine (with its BSP fallback)
 * on generated models of 1k-50k faces, called as `meshDifference` with
 * `exactFirst`, as the unite / subtract / intersect verbs call it.
 *
 *   npm run bench:boolean                          # every case at 1k, 10k and 50k faces
 *   npm run bench:boolean -- --sizes 50000 --case pockets
 *   PROF=1 npm run bench:boolean -- ...            # and a CPU profile of the second timed run
 *
 * Cases:
 *   one-cut   a small box pocketed into one panel of a façade grid: the cut
 *             is local, so its cost should not follow the model's size.
 *   slab-cut  a shaft cut through every floor slab of a slab-and-wall tower.
 *   pockets   a pocket in EVERY panel of a façade grid: both operands large
 *             (the cutter has ~1/10 the faces of the model), boxes spread
 *             over two axes. The face-pair broad phase is what this measures.
 *
 * Times are the median of the runs, in ms, with the broad phase's counts
 * (`pairs` solved, `pruned` without a solve). Built with esbuild and run in
 * plain node, as a host runs the kernel.
 */
import { writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { meshGLToHalfEdge } from '../../packages/kernel/src/core/half-edge/MeshGLConverter';
import { loadExactBooleanEngine, meshDifference } from '../../packages/kernel/src/core/bsp/MeshBoolean';
import { loadKernel } from '../../packages/kernel/src/core/kernelLoad';

type V3 = [number, number, number];
class Soup {
    readonly pos: number[] = [];
    readonly tris: number[] = [];
    private readonly index = new Map<string, number>();
    vertex(key: string, p: V3): number {
        let i = this.index.get(key);
        if (i === undefined) { i = this.pos.length / 3; this.pos.push(...p); this.index.set(key, i); }
        return i;
    }
    quad(a: number, b: number, c: number, d: number, out: V3): void {
        const P = (i: number): V3 => [this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]];
        const [pa, pb, pc] = [P(a), P(b), P(c)];
        const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] >= 0) this.tris.push(a, b, c, a, c, d);
        else this.tris.push(a, d, c, a, c, b);
    }
    mesh(): HalfEdgeMesh {
        return meshGLToHalfEdge({ numProp: 3, vertProperties: new Float64Array(this.pos), triVerts: new Uint32Array(this.tris) }, { mergeCoplanar: true });
    }
}
const add = (o: V3, ...terms: [number, V3][]): V3 => {
    const r: V3 = [...o];
    for (const [s, d] of terms) for (let k = 0; k < 3; k++) r[k] += s * d[k];
    return r;
};
const neg = (d: V3): V3 => [-d[0], -d[1], -d[2]];
interface Panel { o: V3; u: V3; z: V3; n: V3 }

/** A wall panel: `nx` × `nz` windows through a slab spanning `u` and `z`, 0.25 thick along `n`. */
function panel(s: Soup, tag: string, o: V3, u: V3, z: V3, n: V3, nx: number, nz: number): Panel {
    const m = 0.6, w = 1.2, h = 1.4, t = 0.25;
    const breaks = (k: number, size: number) => { const b = [0]; for (let i = 0; i < k; i++) b.push(b[b.length - 1] + m, b[b.length - 1] + m + size); b.push(b[b.length - 1] + m); return b; };
    const A = breaks(nx, w), B = breaks(nz, h);
    const vx = (i: number, j: number, c: 0 | 1) => s.vertex(`${tag}:${i}:${j}:${c}`, add(o, [A[i], u], [B[j], z], [c * t, n]));
    for (let i = 0; i + 1 < A.length; i++) for (let j = 0; j + 1 < B.length; j++) {
        if (i % 2 === 1 && j % 2 === 1) {
            s.quad(vx(i, j, 0), vx(i + 1, j, 0), vx(i + 1, j, 1), vx(i, j, 1), z);
            s.quad(vx(i, j + 1, 0), vx(i + 1, j + 1, 0), vx(i + 1, j + 1, 1), vx(i, j + 1, 1), neg(z));
            s.quad(vx(i, j, 0), vx(i, j + 1, 0), vx(i, j + 1, 1), vx(i, j, 1), u);
            s.quad(vx(i + 1, j, 0), vx(i + 1, j + 1, 0), vx(i + 1, j + 1, 1), vx(i + 1, j, 1), neg(u));
            continue;
        }
        s.quad(vx(i, j, 0), vx(i + 1, j, 0), vx(i + 1, j + 1, 0), vx(i, j + 1, 0), neg(n));
        s.quad(vx(i, j, 1), vx(i + 1, j, 1), vx(i + 1, j + 1, 1), vx(i, j + 1, 1), n);
    }
    const last = { i: A.length - 1, j: B.length - 1 };
    for (let i = 0; i < last.i; i++) {
        s.quad(vx(i, 0, 0), vx(i + 1, 0, 0), vx(i + 1, 0, 1), vx(i, 0, 1), neg(z));
        s.quad(vx(i, last.j, 0), vx(i + 1, last.j, 0), vx(i + 1, last.j, 1), vx(i, last.j, 1), z);
    }
    for (let j = 0; j < last.j; j++) {
        s.quad(vx(0, j, 0), vx(0, j + 1, 0), vx(0, j + 1, 1), vx(0, j, 1), neg(u));
        s.quad(vx(last.i, j, 0), vx(last.i, j + 1, 0), vx(last.i, j + 1, 1), vx(last.i, j, 1), u);
    }
    return { o, u, z, n };
}
function slab(s: Soup, tag: string, lo: V3, hi: V3): void {
    const c = (x: number, y: number, zz: number) => s.vertex(`${tag}:${x}${y}${zz}`, [x ? hi[0] : lo[0], y ? hi[1] : lo[1], zz ? hi[2] : lo[2]]);
    s.quad(c(0, 0, 0), c(1, 0, 0), c(1, 1, 0), c(0, 1, 0), [0, 0, -1]);
    s.quad(c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1), [0, 0, 1]);
    s.quad(c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1), [0, -1, 0]);
    s.quad(c(0, 1, 0), c(1, 1, 0), c(1, 1, 1), c(0, 1, 1), [0, 1, 0]);
    s.quad(c(0, 0, 0), c(0, 1, 0), c(0, 1, 1), c(0, 0, 1), [-1, 0, 0]);
    s.quad(c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1), [1, 0, 0]);
}
interface Case { name: string; a: HalfEdgeMesh; b: HalfEdgeMesh }

function facadeSoup(faces: number): { s: Soup; panels: Panel[] } {
    const s = new Soup();
    const count = Math.max(1, Math.round(faces / 70));
    const cols = Math.ceil(Math.sqrt(count * 2));
    const width = 0.6 + 4 * 1.8, height = 0.6 + 4 * 2.0;
    const panels: Panel[] = [];
    for (let k = 0; k < count; k++) {
        panels.push(panel(s, `p${k}`, [(k % cols) * (width + 0.05), 0, Math.floor(k / cols) * (height + 0.05)], [1, 0, 0], [0, 0, 1], [0, 1, 0], 4, 4));
    }
    return { s, panels };
}
/** A box in panel `p`'s corner margin, 0.1 into its front face. */
function pocket(s: Soup, tag: string, p: Panel): void {
    const o = p.o;
    slab(s, tag, [o[0] + 0.1, o[1] - 0.1, o[2] + 0.1], [o[0] + 0.4, o[1] + 0.1, o[2] + 0.4]);
}
function oneCut(faces: number): Case {
    const { s, panels } = facadeSoup(faces);
    const c = new Soup();
    pocket(c, 'c', panels[Math.floor(panels.length / 2)]);
    return { name: 'one-cut', a: s.mesh(), b: c.mesh() };
}
function pockets(faces: number): Case {
    const { s, panels } = facadeSoup(faces);
    const c = new Soup();
    panels.forEach((p, k) => pocket(c, `c${k}`, p));
    return { name: 'pockets', a: s.mesh(), b: c.mesh() };
}
function slabCut(faces: number): Case {
    const s = new Soup();
    const STORIES = 20;
    const bays = Math.max(1, Math.round((faces / STORIES - 6) / (4 * 14)));
    const bay = 0.6 + 2 * 1.8, story = 0.6 + 2.0 + 0.3;
    const side = bays * (bay + 0.05);
    for (let f = 0; f < STORIES; f++) {
        const z0 = f * (story + 0.35);
        slab(s, `s${f}`, [-0.5, -0.5, z0], [side + 1.35, side + 1.35, z0 + 0.3]);
        const zw = z0 + 0.35;
        for (let b = 0; b < bays; b++) {
            const a = 0.3 + b * (bay + 0.05);
            panel(s, `f${f}s${b}`, [a, 0, zw], [1, 0, 0], [0, 0, 1], [0, 1, 0], 2, 1);
            panel(s, `f${f}n${b}`, [a, side + 0.6, zw], [1, 0, 0], [0, 0, 1], [0, 1, 0], 2, 1);
            panel(s, `f${f}w${b}`, [0, a, zw], [0, 1, 0], [0, 0, 1], [1, 0, 0], 2, 1);
            panel(s, `f${f}e${b}`, [side + 0.6, a, zw], [0, 1, 0], [0, 0, 1], [1, 0, 0], 2, 1);
        }
    }
    const c = new Soup();
    const mid = side / 2;
    slab(c, 'shaft', [mid - 0.7, mid - 0.9, -1], [mid + 0.7, mid + 0.9, STORIES * (story + 0.35) + 1]);
    return { name: 'slab-cut', a: s.mesh(), b: c.mesh() };
}

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const SIZES = (flag('--sizes') ?? '1000,10000,50000').split(',').map(Number);
const ONLY = flag('--case');
const RUNS = Number(flag('--runs') ?? 3);
const DUMP = process.env.DUMP ?? '';
await loadKernel();
await loadExactBooleanEngine();
for (const size of SIZES) {
    for (const make of [oneCut, slabCut, pockets]) {
        const c = make(size);
        if (ONLY && c.name !== ONLY) continue;
        const xs: number[] = [];
        let summary = '';
        for (let k = 0; k < RUNS; k++) {
            let ss: Session | null = null;
            if (process.env.PROF && k === 1) { ss = new Session(); ss.connect(); ss.post('Profiler.enable'); ss.post('Profiler.start'); }
            const t0 = performance.now();
            const r = meshDifference(c.a, c.b, { exactFirst: true });
            xs.push(performance.now() - t0);
            if (ss) {
                const s = ss;
                s.post('Profiler.stop', (_e, p) => { writeFileSync(`/tmp/boolean-${c.name}-${size}.cpuprofile`, JSON.stringify(p.profile)); s.disconnect(); });
            }
            if (!r.ok) throw new Error(`${c.name}@${size} refused: ${r.reason} ${r.detail}`);
            summary = `${r.mesh.faces.size} result faces, engine ${r.engine?.used ?? '?'}${r.engine?.exactRefusal ? ` (exact: ${r.engine.exactRefusal})` : ''}, exact ${r.engine?.exactMs.toFixed(0)} ms`;
            if (DUMP && k === 0) writeFileSync(`${DUMP}-${c.name}-${size}.json`, JSON.stringify(r.mesh.toJSON()));
        }
        xs.sort((p, q) => p - q);
        console.log(`${c.name}@${size}: A ${c.a.faces.size} faces, B ${c.b.faces.size}; ${summary}; median ${xs[xs.length >> 1].toFixed(0)} ms (min ${xs[0].toFixed(0)}, max ${xs[xs.length - 1].toFixed(0)})`);
    }
}
