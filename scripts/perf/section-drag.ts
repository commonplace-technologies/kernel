/**
 * A section plane dragged through a building: each cut of a drag, with the
 * bodies' plane-free work kept between cuts (`SectionCutCache`), as a host
 * does while the plane moves. The building is buildingSMART's sample
 * duplex (12,124 faces) and clinic (95,743 faces), read from the IFC corpus
 * cache (`npm run corpus:fetch -- ifc`).
 *
 *   npm run bench:section
 *   PROF=1 npm run bench:section     # and a CPU profile of the clinic's drag
 *   PUBLIC=1 npm run bench:section   # through the public `section`
 *   NOCACHE=1 npm run bench:section  # with nothing kept between cuts
 *
 * A drag is 200 cuts 13 mm apart through a plan at 1 m (duplex) or 1.2 m
 * (clinic) above the file's datum, after one cut that fills the cache; the
 * median is reported in ms and held to the target below (exit 1 above it).
 * Built with esbuild and run in plain node, as a host runs the kernel.
 */
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Session } from 'node:inspector';
import { readIfc } from '../../packages/kernel-ifc/src/ifcApi';
import { meshOf } from '../../packages/kernel/src/core/half-edge/ModelTable';
import { loadKernel } from '../../packages/kernel/src/core/kernelLoad';
import { Matrix4, Vector3 } from '../../packages/kernel/src/core/math/linear';
import { cutSection, SectionCutCache, type SectionCutBody } from '../../packages/kernel/src/core/analysis/SectionCut';
import { section } from '../../packages/kernel/src/core/sectionApi';
import { modelOf } from '../../packages/kernel/src/core/Model';

const CACHE = process.env.CORPUS_CACHE ?? join(homedir(), '.cache', 'kernel-corpus');
/** Median ms per cut while dragging: one frame at 60 Hz for a house; a tenth of a second for a large building. */
const CASES = [
    { name: 'duplex', file: 'ifc/duplex-apartment/duplex-a-20110907.ifc', height: 1.0, targetMs: 16 },
    { name: 'clinic', file: 'ifc/medical-dental-clinic/clinic-architectural.ifc', height: 1.2, targetMs: 100 },
];

await loadKernel();
let failed = false;
for (const c of CASES) {
    const path = join(CACHE, c.file);
    if (!existsSync(path)) { console.log(`${c.name}: not in the corpus cache (${path}); run npm run corpus:fetch -- ifc`); failed = true; continue; }
    const read = await readIfc(new Uint8Array(readFileSync(path)), { document: false });
    if (!read.ok) throw new Error(`${c.name}: IFC read refused`);
    const bodies: SectionCutBody[] = [];
    let faces = 0;
    for (const e of read.elements) for (const b of e.bodies) {
        const mesh = meshOf(b.model);
        faces += mesh.faces.size;
        bodies.push({ mesh, matrix: new Matrix4().fromArray(b.matrix) });
    }
    const cache = new SectionCutCache();
    const versions = bodies.map(() => 1);
    const at = (z: number) => ({ origin: new Vector3(0, 0, z), x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z: new Vector3(0, 0, 1) });
    const z0 = c.height;
    let t = performance.now();
    const placed = bodies.map((b) => ({ model: modelOf(b.mesh), matrix: Array.from(b.matrix!.elements) }));
    const first = cutSection(bodies, at(z0), { cache, versions });
    if (process.env.PUBLIC) section(placed, { origin: [0, 0, z0], normal: [0, 0, 1] });
    const firstMs = performance.now() - t;
    let ss: Session | null = null;
    if (process.env.PROF && c.name === 'clinic') { ss = new Session(); ss.connect(); ss.post('Profiler.enable'); ss.post('Profiler.start'); }
    const xs: number[] = [];
    for (let i = 1; i <= 200; i++) {
        t = performance.now();
        const z = z0 + (i % 31) * 0.013;
        if (process.env.PUBLIC) section(placed, { origin: [0, 0, z], normal: [0, 0, 1] });
        else cutSection(bodies, at(z), process.env.NOCACHE ? {} : { cache, versions });
        xs.push(performance.now() - t);
    }
    if (ss) ss.post('Profiler.stop', (_e, r) => { writeFileSync('section-drag.cpuprofile', JSON.stringify(r.profile)); console.log('profile: section-drag.cpuprofile'); });
    xs.sort((a, b) => a - b);
    const median = xs[100];
    const ok = median <= c.targetMs;
    if (!ok) failed = true;
    console.log(`${c.name}: ${faces} faces, ${bodies.length} bodies, ${first.regions.length} regions; first cut ${firstMs.toFixed(0)} ms; drag median ${median.toFixed(1)} ms, p90 ${xs[180].toFixed(1)} ms (target ${c.targetMs}) ${ok ? 'ok' : 'OVER'}`);
}
process.exit(failed ? 1 : 0);
