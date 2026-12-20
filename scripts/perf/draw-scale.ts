/**
 * Draw at architectural scale: a closed rectangle drawn on one panel of a
 * generated model of 10k-100k faces, through the Line verb, as a tool
 * commits it. What it costs should depend on the panel, not the model.
 *
 *   npm run bench:draw                       # façade grid and slab-and-wall at 10k and 50k faces
 *   npm run bench:draw -- --sizes 50000      # one size
 *   PROF=1 npm run bench:draw -- --sizes 50000   # and a CPU profile of the second timed draw
 *
 * Times are the median of five draws, in ms. Built with esbuild and run in
 * plain node, as a host runs the kernel, not under vitest, whose setup turns
 * on checks a shipped build does not run.
 */
import { writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { meshGLToHalfEdge } from '../../packages/kernel/src/core/half-edge/MeshGLConverter';
import { meshVerbContext } from '../../packages/kernel/src/core/commands/MeshHistory';
import { drawPolyline } from '../../packages/kernel/src/core/verbs/lineVerb';
import { activeMesh, type MeshVerbContext } from '../../packages/kernel/src/core/verbs/VerbCore';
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
interface Model { name: string; mesh: HalfEdgeMesh; panels: Panel[] }
function facadeGrid(faces: number): Model {
    const s = new Soup();
    const count = Math.round(faces / 70);
    const cols = Math.ceil(Math.sqrt(count * 2));
    const width = 0.6 + 4 * 1.8, height = 0.6 + 4 * 2.0;
    const panels: Panel[] = [];
    for (let k = 0; k < count; k++) {
        panels.push(panel(s, `p${k}`, [(k % cols) * (width + 0.05), 0, Math.floor(k / cols) * (height + 0.05)], [1, 0, 0], [0, 0, 1], [0, 1, 0], 4, 4));
    }
    return { name: 'facade-grid', mesh: s.mesh(), panels };
}
function slabAndWall(faces: number): Model {
    const s = new Soup();
    const STORIES = 20;
    const bays = Math.max(1, Math.round((faces / STORIES - 6) / (4 * 14)));
    const bay = 0.6 + 2 * 1.8, story = 0.6 + 2.0 + 0.3;
    const side = bays * (bay + 0.05);
    const panels: Panel[] = [];
    for (let f = 0; f < STORIES; f++) {
        const z0 = f * (story + 0.35);
        slab(s, `s${f}`, [-0.5, -0.5, z0], [side + 1.35, side + 1.35, z0 + 0.3]);
        const zw = z0 + 0.35;
        for (let b = 0; b < bays; b++) {
            const a = 0.3 + b * (bay + 0.05);
            panels.push(panel(s, `f${f}s${b}`, [a, 0, zw], [1, 0, 0], [0, 0, 1], [0, 1, 0], 2, 1));
            panels.push(panel(s, `f${f}n${b}`, [a, side + 0.6, zw], [1, 0, 0], [0, 0, 1], [0, 1, 0], 2, 1));
            panels.push(panel(s, `f${f}w${b}`, [0, a, zw], [0, 1, 0], [0, 0, 1], [1, 0, 0], 2, 1));
            panels.push(panel(s, `f${f}e${b}`, [side + 0.6, a, zw], [0, 1, 0], [0, 0, 1], [1, 0, 0], 2, 1));
        }
    }
    return { name: 'slab-and-wall', mesh: s.mesh(), panels };
}

/** Draw a closed rectangle in panel `p`'s corner margin; the result's JSON (for an A/B compare). */
async function drawOn(ctx: MeshVerbContext, p: Panel, k: number): Promise<void> {
    const off = 0.1 + 0.02 * (k % 5);
    const corner = (a: number, b: number) => add(p.o, [a, p.u], [b, p.z]);
    const r = await drawPolyline(ctx, { points: [corner(off, off), corner(off + 0.3, off), corner(off + 0.3, off + 0.3), corner(off, off + 0.3)], closed: true });
    if (!r.ok) throw new Error(`draw refused: ${JSON.stringify(r.error)}`);
    if (r.created.faces.length === 0) throw new Error('draw made no face');
}

const args = process.argv.slice(2);
const sizesAt = args.indexOf('--sizes');
const SIZES = sizesAt >= 0 ? args[sizesAt + 1].split(',').map(Number) : [10_000, 50_000];
const onlyAt = args.indexOf('--model');
const DUMP = process.env.DUMP ?? '';
const drawsAt = args.indexOf('--draws');
/** Timed draws per model, each on its own panel; the median is reported. */
const DRAWS = drawsAt >= 0 ? Number(args[drawsAt + 1]) : 5;
await loadKernel();
for (const size of SIZES) {
    for (const make of [facadeGrid, slabAndWall]) {
        const model = make(size);
        if (onlyAt >= 0 && model.name !== args[onlyAt + 1]) continue;
        const ctx = meshVerbContext(model.mesh);
        const mid = (k: number) => model.panels[Math.floor((model.panels.length * (2 * k + 1)) / (2 * DRAWS + 2)) % model.panels.length];
        await drawOn(ctx, model.panels[0], 0);
        const xs: number[] = [];
        for (let k = 0; k < DRAWS; k++) {
            let ss: Session | null = null;
            if (process.env.PROF && k === 1) { ss = new Session(); ss.connect(); ss.post('Profiler.enable'); ss.post('Profiler.start'); }
            const t0 = performance.now();
            await drawOn(ctx, mid(k), k + 1);
            xs.push(performance.now() - t0);
            if (ss) {
                const s = ss;
                s.post('Profiler.stop', (_e, r) => { writeFileSync(`/tmp/draw-${model.name}-${size}.cpuprofile`, JSON.stringify(r.profile)); s.disconnect(); });
            }
        }
        const mesh = activeMesh(ctx);
        if (DUMP) writeFileSync(`${DUMP}-${model.name}-${size}.json`, JSON.stringify(mesh.toJSON()));
        xs.sort((a, b) => a - b);
        console.log(`${model.name}@${size}: ${mesh.faces.size} faces; draw median ${xs[xs.length >> 1].toFixed(1)} ms (min ${xs[0].toFixed(1)}, max ${xs[xs.length - 1].toFixed(1)})`);
    }
}
