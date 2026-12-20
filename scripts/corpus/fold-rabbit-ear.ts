/**
 * Whether Rabbit Ear (Amber Kraft's origami library, GPL-3.0) takes what
 * `writeFold` writes: each file of the `fold` suite read with `readFold`,
 * written back with `writeFold`, and the written file given to Rabbit Ear,
 * which must find nothing wrong with it (`ear.graph.validate`) and, folding
 * the crease pattern to each frame's fold angles itself
 * (`ear.graph.makeVerticesCoordsFolded`), must put the vertices where the
 * frame says (after the best rigid fit, as the suite's fold step).
 *
 * Rabbit Ear is not a dependency of this repository; install it apart and
 * name its folder:
 *
 *   npm i --prefix /tmp/rabbit-ear rabbit-ear@0.9.42
 *   RABBIT_EAR=/tmp/rabbit-ear/node_modules/rabbit-ear/module/index.js \
 *     TSX_TSCONFIG_PATH=config/tsconfig.app.json node --import tsx scripts/corpus/fold-rabbit-ear.ts
 *
 * The files come from the suite's cache (scripts/corpus/fetch.mjs fold).
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadKernel } from '@commonplace-technologies/kernel';
import { readFold, writeFold } from '@commonplace-technologies/kernel-fold';
import { FOLD_STATE_REL, stateMiss } from './fold';
import { meshOf } from '../../packages/kernel/src/core/half-edge/ModelTable';

type Graph = Record<string, unknown>;
interface Ear {
    graph: {
        populate(g: Graph): Graph;
        validate(g: Graph): string[];
        makeVerticesCoordsFolded(g: Graph): number[][];
    };
}

const root = resolve(import.meta.dirname, '../..');
const cache = resolve(process.env.CORPUS_CACHE ?? join(homedir(), '.cache', 'kernel-corpus'), 'fold');
const manifest = JSON.parse(readFileSync(join(root, 'test-models/corpus/fold/manifest.json'), 'utf8')) as { entries: { id: string; file: string }[] };

async function main(): Promise<void> {
    if (!process.env.RABBIT_EAR) throw new Error('set RABBIT_EAR to rabbit-ear\'s module entry (see the header)');
    const ear = ((await import(pathToFileURL(process.env.RABBIT_EAR).href)) as { default: Ear }).default;
    for (const k of ['log', 'info', 'warn', 'debug'] as const) console[k] = () => {};
    await loadKernel();
    const tally = { written: 0, refused: 0, valid: 0, states: 0, agree: 0 };
    const lines: string[] = [];
    for (const e of manifest.entries) {
        const read = await readFold(readFileSync(join(cache, e.file), 'utf8'));
        if (!read.ok) continue;
        const w = writeFold(meshOf(read.model), { units: 'mm' });
        if (!w.ok) { tally.refused++; continue; }
        tally.written++;
        const doc = JSON.parse(w.text) as Graph & { file_frames?: Graph[] };
        const { file_frames: frames, ...key } = doc;
        const problems = ear.graph.validate(ear.graph.populate(structuredClone(key)));
        if (problems.length === 0) tally.valid++;
        else lines.push(`${e.id}: Rabbit Ear finds ${problems.length} problems: ${problems.slice(0, 2).join('; ')}`);
        (frames ?? []).forEach((f, k) => {
            const angles = f.edges_foldAngle as number[] | undefined;
            const want = f.vertices_coords as number[][] | undefined;
            if (!angles || !want) return;
            tally.states++;
            const folded = ear.graph.makeVerticesCoordsFolded(ear.graph.populate({ ...structuredClone(key), edges_foldAngle: angles }));
            const pairs = want.map((p, i) => [[folded[i][0], folded[i][1], folded[i][2] ?? 0], [p[0], p[1], p[2] ?? 0]] as [[number, number, number], [number, number, number]]);
            const { rel } = stateMiss(pairs);
            if (rel <= FOLD_STATE_REL) tally.agree++;
            else lines.push(`${e.id} frame ${k + 1}: Rabbit Ear folds it ${rel.toExponential(1)} of the sheet from where the file puts it`);
        });
    }
    process.stdout.write(`${lines.join('\n')}${lines.length ? '\n' : ''}`);
    process.stdout.write(`written ${tally.written} (not written ${tally.refused}); Rabbit Ear validates ${tally.valid}; folded states ${tally.agree} of ${tally.states} where the file puts them\n`);
}

void main();
