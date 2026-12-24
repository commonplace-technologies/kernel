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
import { meshVerbContext } from '../../packages/kernel/src/core/commands/MeshHistory';
import { drawPolyline } from '../../packages/kernel/src/core/verbs/lineVerb';
import { activeMesh, type MeshVerbContext } from '../../packages/kernel/src/core/verbs/VerbCore';
import { loadKernel } from '../../packages/kernel/src/core/kernelLoad';
import { add, facadeGrid, slabAndWall, type Panel } from './scaleModels';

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
