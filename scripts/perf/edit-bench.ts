/**
 * Everyday edits, timed through the public verbs on Model handles, as a
 * host calls them: draw, push, undo, redo and subtract, on small models
 * and on generated models at architectural scale (scaleModels.ts).
 *
 *   npm run bench:edits -- --small                 # a box, a pocket, a hole, flat and curved Booleans
 *   npm run bench:edits -- --locality              # the same edits at 2k and 20k faces, and the work they do
 *   npm run bench:edits -- --scale 10000,50000     # façade grid and slab-and-wall at those sizes
 *   npm run bench:edits -- --small --reps 5        # fewer repetitions
 *   OUT=<file> npm run bench:edits -- --small      # the timings as JSON, for compare-edits.mjs
 *   PROF='small: push face in' npm run bench:edits -- --small   # a CPU profile of that edit's first run
 *
 * At scale a cut is timed two ways. "subtract box" subtracts the cutter
 * from the whole model, as a host calling `subtract` on the model gets.
 * "subtract box from its panel" copies out only the panel's solid
 * (`copyPart`) and subtracts the cutter from that, as Modeler's Subtract
 * does with the solids a person selected; its time should not follow the
 * model's size.
 *
 * Two checks need no stable machine, so a pull request can run them:
 *
 * - Locality. A local edit (a rectangle drawn on one panel, then pushed)
 *   should cost about the same on a model ten times larger. The report
 *   gives each edit's time at 20k faces over its time at 2k; a ratio
 *   above LOCALITY_LIMIT says the edit does work in proportion to the
 *   whole model.
 * - Work counters. During each edit the bench counts whole-model reloads
 *   (`HalfEdgeMesh.fromJSON`) and journal resets (`KernelJournal.untrackAll`,
 *   after which the next restore reads the whole model). A draw or a push
 *   on one panel should do neither.
 *
 * Both are reported, not enforced: the process exits 0 unless PERF_STRICT=1.
 * Times are the median of the repetitions after the first, in ms. Built with
 * esbuild (edit-bench.mjs) and run in plain node, not under vitest, whose
 * setup turns on checks a shipped build does not run.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { KernelJournal } from '../../packages/kernel/src/core/half-edge/KernelJournal';
import { loadKernel, Model, draw, offset, subtract, unite, develop, sweep, undo, redo } from '../../packages/kernel/src/kernel/index';
import { Vector3 } from '../../packages/kernel/src/core/math/linear';
import { modelOf } from '../../packages/kernel/src/core/Model';
import { meshOf } from '../../packages/kernel/src/core/half-edge/ModelTable';
import { findDisjointFaceShells } from '../../packages/kernel/src/core/half-edge/DisjointShells';
import { copyPart } from '../../packages/kernel/src/core/half-edge/PartCopy';
import { add, facadeGrid, slabAndWall, type Panel, type ScaleModel, type V3 } from './scaleModels';

/** Locality: time at the larger size over time at the smaller, above which an edit is flagged. */
const LOCALITY_LIMIT = 3;
/** Edits whose counters must read zero: local edits on one panel. */
const LOCAL_EDITS = ['draw rectangle', 'push face in'];

interface Record { times: number[]; reloads: number[]; resets: number[] }
const R: { [key: string]: Record } = {};
const counts = { reloads: 0, resets: 0 };
{
    const fromJSON = HalfEdgeMesh.prototype.fromJSON;
    HalfEdgeMesh.prototype.fromJSON = function (this: HalfEdgeMesh, data: unknown) { counts.reloads++; return fromJSON.call(this, data); };
    const untrackAll = KernelJournal.prototype.untrackAll;
    KernelJournal.prototype.untrackAll = function (this: KernelJournal, forever?: boolean) { counts.resets++; return untrackAll.call(this, forever); };
}

let profileKey = process.env.PROF ?? '';
/** Time `f` under `key`, with its work counters; a key starting "warmup" is left out of reports. */
async function timed<T>(key: string, f: () => Promise<T> | T): Promise<T> {
    let session: Session | null = null;
    if (profileKey === key) {
        profileKey = '';
        session = new Session();
        session.connect();
        session.post('Profiler.enable');
        session.post('Profiler.start');
    }
    counts.reloads = 0;
    counts.resets = 0;
    const t = performance.now();
    const r = await f();
    const ms = performance.now() - t;
    const rec = (R[key] ??= { times: [], reloads: [], resets: [] });
    rec.times.push(ms);
    rec.reloads.push(counts.reloads);
    rec.resets.push(counts.resets);
    if (process.env.LIVE) console.log(`  ${key}: ${ms.toFixed(1)} ms`);
    if (session) {
        const s = session;
        const file = `edit-bench-${key.replace(/[^a-z0-9]+/gi, '_')}.cpuprofile`;
        await new Promise<void>((done) => s.post('Profiler.stop', (_e, out) => {
            writeFileSync(file, JSON.stringify((out as { profile: unknown }).profile));
            s.disconnect();
            console.log(`profile: ${file}`);
            done();
        }));
    }
    return r;
}
/** Drop the last record under `key` (an edit that was refused). */
function drop(key: string): void {
    const rec = R[key];
    if (rec) { rec.times.pop(); rec.reloads.pop(); rec.resets.pop(); }
}

function ok(label: string, r: { ok: boolean; error?: unknown }): void {
    if (!r.ok) throw new Error(`${label} refused: ${JSON.stringify(r.error).slice(0, 300)}`);
}
/** Of the faces `ids`, the one with the fewest vertices: the face a drawn outline closed. */
function smallest(model: Model, ids: readonly string[]): string {
    const mesh = meshOf(model);
    let best = '', fewest = Infinity;
    for (const id of ids) {
        const f = mesh.faces.get(id);
        if (!f) continue;
        const n = mesh.getFaceVertices(f, 'all').length;
        if (n < fewest) { fewest = n; best = id; }
    }
    if (!best) throw new Error('no created face');
    return best;
}
/** The face whose normal is within ~8° of `n` and whose centroid is nearest `p`. */
function faceAt(model: Model, p: V3, n: V3): string {
    const mesh = meshOf(model);
    let best = '', nearest = Infinity;
    for (const f of mesh.faces.values()) {
        const vs = mesh.getFaceVertices(f);
        if (vs.length < 3) continue;
        const c = [0, 0, 0];
        const normal = [0, 0, 0];
        for (let i = 0; i < vs.length; i++) {
            const a = vs[i].position, b = vs[(i + 1) % vs.length].position;
            c[0] += a.x / vs.length; c[1] += a.y / vs.length; c[2] += a.z / vs.length;
            // Newell's method for the polygon's normal.
            normal[0] += (a.y - b.y) * (a.z + b.z);
            normal[1] += (a.z - b.z) * (a.x + b.x);
            normal[2] += (a.x - b.x) * (a.y + b.y);
        }
        const length = Math.hypot(normal[0], normal[1], normal[2]) || 1;
        if ((normal[0] * n[0] + normal[1] * n[1] + normal[2] * n[2]) / length < 0.99) continue;
        const d = Math.hypot(c[0] - p[0], c[1] - p[1], c[2] - p[2]);
        if (d < nearest) { nearest = d; best = f.id; }
    }
    if (!best) throw new Error('no face');
    return best;
}
async function boxModel(lo: V3, hi: V3): Promise<Model> {
    const m = new Model();
    ok('box', await draw.cuboid(m, { base: { kind: 'rectangle', corners: [[lo[0], lo[1], lo[2]], [hi[0], lo[1], lo[2]], [hi[0], hi[1], lo[2]], [lo[0], hi[1], lo[2]]] }, height: hi[2] - lo[2] }));
    return m;
}

/** Small models: what a person does in the first minute. */
async function small(reps: number): Promise<void> {
    for (let i = 0; i < reps; i++) {
        const m = await timed('small: draw box', () => boxModel([0, 0, 0], [2, 2, 1]));
        const rect = await timed('small: draw rectangle on face', () => draw.line(m, { points: [[0.5, 0.5, 1], [1.5, 0.5, 1], [1.5, 1.5, 1], [0.5, 1.5, 1]], closed: true }));
        ok('rectangle', rect);
        const pocket = smallest(m, rect.created.faces);
        await timed('small: push face in', async () => ok('push', await offset(m, { mode: 'push', faceIds: [pocket], distance: -0.3 })));
        const side = faceAt(m, [2, 1, 0.5], [1, 0, 0]);
        await timed('small: pull face out', async () => ok('pull', await offset(m, { mode: 'push', faceIds: [side], distance: 0.4 })));
        await timed('small: undo', () => undo(m));
        await timed('small: redo', () => redo(m));

        // A circle on the top, pushed through: a drilled hole with a curved wall.
        const m2 = await boxModel([0, 0, 0], [2, 2, 1]);
        const top = faceAt(m2, [1, 1, 1], [0, 0, 1]);
        const circle = await timed('small: draw circle on face', () => draw.circle(m2, { center: [1, 1, 1], radius: 0.3, hostFaceId: top }));
        ok('circle', circle);
        const disc = smallest(m2, circle.created.faces);
        await timed('small: push circle through', async () => ok('hole', await offset(m2, { mode: 'push', faceIds: [disc], distance: -1 })));

        const m3 = await boxModel([0, 0, 0], [2, 2, 1]);
        const box = await boxModel([0.5, 0.5, -1], [1.5, 1.5, 2]);
        await timed('small: subtract box', async () => ok('subtract box', await subtract(m3, { other: box })));

        const m4 = await boxModel([0, 0, 0], [2, 2, 1]);
        const cylinder = new Model();
        ok('cylinder', await draw.cuboid(cylinder, { base: { kind: 'sector', center: [0.7, 0.9, -0.5], rim: [1.1, 0.9, -0.5], normal: [0, 0, 1], sweepDegrees: 360 }, height: 2 }));
        await timed('small: subtract cylinder', async () => ok('subtract cylinder', await subtract(m4, { other: cylinder })));

        // A developable sheet on a rail, pushed to a curved slab, then a window cut through it.
        const m5 = new Model();
        const sheet = await develop(m5, { kind: 'rail', rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]], family: { kind: 'cylindrical', offset: [0, 0, 2] } });
        ok('develop', sheet);
        const sheetFace = (sheet as { value?: { faceId?: string } }).value?.faceId;
        if (!sheetFace) throw new Error('develop made no face');
        await timed('curved: push sheet to slab', async () => ok('push sheet', await offset(m5, { mode: 'push', faceIds: [sheetFace], distance: 0.05 })));
        const window = await boxModel([1.2, -1, 0.6], [1.8, 2, 1.4]);
        await timed('curved: subtract window', async () => ok('curved subtract', await subtract(m5, { other: window })));

        // Three cylinders on crossing axes united, then the big wall's upper piece pushed out:
        // the union merges many pieces, and the push moves a curved wall where two curved neighbors meet it.
        const cylinder3 = async (center: V3, rim: V3, normal: V3): Promise<Model> => {
            const c = new Model();
            ok('cylinder', await draw.cuboid(c, { base: { kind: 'sector', center, rim, normal, sweepDegrees: 360 }, height: 20 }));
            return c;
        };
        const m6 = await cylinder3([0, 0, -10], [5, 0, -10], [0, 0, 1]);
        const cx = await cylinder3([-10, 0, 0], [-10, 0, 4.5], [1, 0, 0]);
        const cy = await cylinder3([0, -10, 0], [4, -10, 0], [0, 1, 0]);
        await timed('curved: unite three crossing cylinders', async () => {
            ok('unite x', await unite(m6, { other: cx }));
            ok('unite y', await unite(m6, { other: cy }));
        });
        const mesh6 = meshOf(m6);
        const piece = [...mesh6.faces.values()].find((f) => f.surface.kind === 'trimmed-rail'
            && mesh6.getFaceVertices(f, 'outer').every((v) => Math.abs(Math.hypot(v.position.x, v.position.y) - 5) < 1e-6)
            && mesh6.getFaceVertices(f, 'outer').some((v) => v.position.z > 9));
        if (!piece) throw new Error('no upper piece of the big wall');
        await timed('curved: push a wall where two curved walls meet it', async () => ok('push wall', await offset(m6, { mode: 'push', faceIds: [piece.id], distance: 0.3 })));

        // A circle swept up a line, round a quarter arc tighter than its radius, and along a line:
        // overlapping pieces, united before the sweep commits.
        const m7 = new Model();
        const mesh7 = meshOf(m7);
        const [v0, v1, v2, v3] = [[0, 0, 0], [0, 0, 2], [1, 0, 3], [3, 0, 3]].map(([x, y, z]) => mesh7.addVertex(new Vector3(x, y, z)));
        const path = [mesh7.makeFaceEdge(v0, v1, true).id];
        path.push(mesh7.makeArcEdge(v1, v2, {
            type: 'arc', center: new Vector3(1, 0, 2), normal: new Vector3(0, 1, 0), radius: 1,
            startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(-1, 0, 0),
        }, true).id);
        path.push(mesh7.makeFaceEdge(v2, v3, true).id);
        const profile = mesh7.makeCircleEdge(new Vector3(0, 0, 0), 1.5, new Vector3(0, 0, 1)).face.id;
        await timed('curved: sweep past a tight turn', async () => ok('sweep', await sweep(m7, { profileFaceId: profile, pathEdgeIds: path })));
    }
}

/** A box through the corner margin of panel `p`, as its own model. */
async function cutterFor(p: Panel): Promise<Model> {
    const a = add(p.o, [0.15, p.u], [0.9, p.z], [-0.2, p.n]);
    const corner = (s: number, t: number): V3 => add(a, [s, p.u], [t, p.z]);
    const cut = new Model();
    const outward = p.n[0] + p.n[1] + p.n[2] > 0 ? 1 : -1;
    ok('cutter', await draw.cuboid(cut, { base: { kind: 'rectangle', corners: [corner(0, 0), corner(0.2, 0), corner(0.2, 0.2), corner(0, 0.2)] }, height: 0.65 * outward }));
    return cut;
}

/** The scale edits on generated models; `tag` names the model and size in each key. */
async function editsOn(model: ScaleModel, tag: string, reps: number, withSubtract: boolean): Promise<void> {
    const m = modelOf(model.mesh);
    for (let k = 0; k <= reps; k++) {
        const p = model.panels[Math.floor((model.panels.length * (2 * k + 1)) / (2 * reps + 4)) % model.panels.length];
        const key = (edit: string) => (k === 0 ? `warmup ${tag}: ${edit}` : `${tag}: ${edit}`);
        const corner = (a: number, b: number) => add(p.o, [a, p.u], [b, p.z]);
        const rect = await timed(key('draw rectangle'), () => draw.line(m, { points: [corner(0.1, 0.1), corner(0.4, 0.1), corner(0.4, 0.4), corner(0.1, 0.4)], closed: true }));
        ok('draw', rect);
        const face = smallest(m, rect.created.faces);
        const pushed = await timed(key('push face in'), () => offset(m, { mode: 'push', faceIds: [face], distance: -0.1 }));
        if (!pushed.ok) {
            console.log(`${tag}: push refused: ${JSON.stringify(pushed.error).slice(0, 200)}`);
            drop(key('push face in'));
        }
        await timed(key('undo'), () => undo(m));
        await timed(key('redo'), () => redo(m));
        if (withSubtract) {
            // The panel's own solid: the shell with a vertex in the panel's plane near its origin.
            const mesh = meshOf(m);
            const host = findDisjointFaceShells(mesh).find((shell) => {
                const f = mesh.faces.get(shell.values().next().value as string);
                const v = f ? mesh.getFaceVertices(f)[0]?.position : undefined;
                if (!v) return false;
                const d = [v.x - p.o[0], v.y - p.o[1], v.z - p.o[2]];
                return Math.abs(d[0] * p.n[0] + d[1] * p.n[1] + d[2] * p.n[2]) < 0.3 && Math.hypot(d[0], d[1], d[2]) < 12;
            });
            if (host) {
                const local = await cutterFor(p);
                await timed(key('subtract box from its panel'), async () => {
                    // The shell's entities: its faces, their loops' half-edges and twins, and their vertices.
                    const keep = new Set<string>();
                    for (const id of host) {
                        const f = mesh.faces.get(id);
                        if (!f) continue;
                        keep.add(id);
                        const loops = [mesh.getFaceHalfEdges(f, 'outer')];
                        for (let i = 0; i < f.innerLoops.length; i++) loops.push(mesh.getFaceHalfEdges(f, i));
                        for (const h of loops.flat()) {
                            keep.add(h.id); keep.add(h.vertex.id);
                            if (h.twin) { keep.add(h.twin.id); keep.add(h.twin.vertex.id); }
                        }
                    }
                    const part = copyPart(mesh, keep);
                    if (!part) throw new Error('copyPart made no part');
                    ok('subtract from panel', await subtract(modelOf(part), { other: local }));
                });
            } else console.log(`${tag}: no panel solid found under the cutter`);
            const cut = await cutterFor(p);
            await timed(key('subtract box'), async () => ok('subtract', await subtract(m, { other: cut })));
        }
    }
    console.log(`${tag}: ${meshOf(m).faces.size} faces`);
}

const med = (v: number[]): number => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };
const ms = (x: number): string => (x >= 1000 ? `${(x / 1000).toFixed(2)} s` : `${x.toFixed(1)} ms`);

/** Locality and work counters, as a markdown report; returns the number of flags. */
async function locality(sizes: [number, number], reps: number, withSubtract: boolean, out: string[]): Promise<number> {
    const tags = sizes.map((s) => `locality ${Math.round(s / 1000)}k`);
    for (let i = 0; i < 2; i++) await editsOn(facadeGrid(sizes[i]), tags[i], reps, withSubtract);
    const edits = ['draw rectangle', 'push face in', 'undo', 'redo', ...(withSubtract ? ['subtract box from its panel', 'subtract box'] : [])];
    let flags = 0;
    out.push(`### Locality: façade grid, ${tags[0].slice(9)} vs ${tags[1].slice(9)} faces`, '');
    out.push(`An edit on one panel should cost about the same on a model ${Math.round(sizes[1] / sizes[0])}× larger. Flagged: ratio above ${LOCALITY_LIMIT}, or a local edit (${LOCAL_EDITS.join(', ')}) that reloads the model or resets the journal.`, '');
    out.push('| Edit | Small | Large | Ratio | Reloads | Journal resets | |', '|---|---:|---:|---:|---:|---:|---|');
    for (const edit of edits) {
        const a = R[`${tags[0]}: ${edit}`], b = R[`${tags[1]}: ${edit}`];
        if (!a?.times.length || !b?.times.length) { out.push(`| ${edit} | | | | | | not run (refused) |`); continue; }
        const ratio = med(b.times) / med(a.times);
        const reloads = Math.max(...b.reloads), resets = Math.max(...b.resets);
        const why: string[] = [];
        if (ratio > LOCALITY_LIMIT) why.push('grows with the model');
        if (LOCAL_EDITS.includes(edit) && (reloads > 0 || resets > 0)) why.push('whole-model work');
        flags += why.length > 0 ? 1 : 0;
        out.push(`| ${edit} | ${ms(med(a.times))} | ${ms(med(b.times))} | ${ratio.toFixed(1)} | ${reloads} | ${resets} | ${why.length ? `⚠ ${why.join('; ')}` : 'ok'} |`);
    }
    out.push('');
    return flags;
}

const args = process.argv.slice(2);
const after = (flag: string): string | undefined => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
const reps = Number(after('--reps') ?? 0);
const withSubtract = !process.env.NOSUB;
const report: string[] = [];
let flags = 0;

await loadKernel();
if (args.includes('--small')) await small(reps || 10);
if (args.includes('--locality')) {
    const sizes = (after('--locality-sizes') ?? '2000,20000').split(',').map(Number) as [number, number];
    flags += await locality(sizes, reps || 3, withSubtract, report);
}
const scaleSizes = after('--scale');
if (scaleSizes) {
    for (const size of scaleSizes.split(',').map(Number)) {
        for (const make of [facadeGrid, slabAndWall]) {
            const model = make(size);
            await editsOn(model, `${model.name}@${Math.round(size / 1000)}k`, reps || 3, withSubtract);
        }
    }
}

const rows: { [key: string]: { median: number; min: number; max: number; first: number; n: number; reloads: number; resets: number; times: number[] } } = {};
const table = ['### Timings', '', '| Edit | Median | Min | Max | First | Runs | Reloads | Journal resets |', '|---|---:|---:|---:|---:|---:|---:|---:|'];
for (const [key, rec] of Object.entries(R)) {
    if (key.startsWith('warmup') || rec.times.length === 0) continue;
    // Small edits drop their first two runs (the code is still warming up); scale edits already ran a warmup.
    const warm = key.startsWith('small') || key.startsWith('curved') ? (rec.times.length > 4 ? rec.times.slice(2) : rec.times) : rec.times;
    rows[key] = {
        median: +med(warm).toFixed(2), min: +Math.min(...warm).toFixed(2), max: +Math.max(...warm).toFixed(2),
        first: +rec.times[0].toFixed(2), n: warm.length, reloads: Math.max(...rec.reloads), resets: Math.max(...rec.resets),
        times: warm.map((t) => +t.toFixed(2)),
    };
    const r = rows[key];
    table.push(`| ${key} | ${ms(r.median)} | ${ms(r.min)} | ${ms(r.max)} | ${ms(r.first)} | ${r.n} | ${r.reloads} | ${r.resets} |`);
}
report.push(...table, '');
const text = report.join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ flags, edits: rows }, null, 1));
if (flags > 0) console.log(`${flags} edit(s) flagged${process.env.PERF_STRICT === '1' ? '' : ' (report only: PERF_STRICT is not set)'}.`);
process.exit(flags > 0 && process.env.PERF_STRICT === '1' ? 1 : 0);
