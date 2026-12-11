#!/usr/bin/env node
// Write the `fold` suite's manifest (test-models/corpus/fold/manifest.json)
// from clones of its three sources, each at the commit the manifest pins:
//
//   node scripts/corpus/fold-manifest.mjs <fold clone> <OrigamiSimulator clone> <Rabbit Ear (robbykraft/Origami) clone>
//
// Every `.fold` file under each source's folder below is an entry, fetched
// by its raw GitHub URL at that commit and pinned by its SHA-256. Nothing
// is copied into this repository: Rabbit Ear's files are GPL-3.0.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../../test-models/corpus/fold/manifest.json');
const SOURCES = [
    { id: 'fold-spec', repo: 'edemaine/fold', folder: 'examples', license: 'MIT', credit: 'FOLD specification examples, Erik Demaine, Jason Ku and Robert Lang, MIT license' },
    { id: 'origami-simulator', repo: 'amandaghassaei/OrigamiSimulator', folder: 'assets', license: 'MIT', credit: 'Origami Simulator example patterns, Amanda Ghassaei, MIT license (box-pleat patterns by Goran Konjevod)' },
    { id: 'rabbit-ear', repo: 'robbykraft/Origami', folder: 'tests/files/fold', license: 'GPL-3.0', credit: 'Rabbit Ear test files, Amber Kraft, GPL-3.0 (fetched to test against, never copied here)' },
];
const clones = process.argv.slice(2);
if (clones.length !== SOURCES.length) {
    console.error('usage: node scripts/corpus/fold-manifest.mjs <fold clone> <OrigamiSimulator clone> <Rabbit Ear clone>');
    process.exit(2);
}
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.fold') ? [join(d, e.name)] : [])).sort();
const entries = [];
const sources = SOURCES.map((s, k) => {
    const root = clones[k];
    const commit = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    for (const path of walk(join(root, s.folder))) {
        const rel = path.slice(root.length + 1);
        const bytes = readFileSync(path);
        const name = rel.slice(s.folder.length + 1).replace(/\.fold$/, '').replace(/[^A-Za-z0-9/_-]+/g, '-').toLowerCase();
        entries.push({
            id: `${s.id}/${name}`,
            file: `${s.id}/${name}.fold`,
            url: `https://raw.githubusercontent.com/${s.repo}/${commit}/${rel.split('/').map(encodeURIComponent).join('/')}`,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            bytes: bytes.length,
            kind: 'fold',
        });
    }
    return { id: s.id, repo: `https://github.com/${s.repo}`, commit, folder: s.folder, license: s.license };
});
const manifest = {
    suite: 'fold',
    title: 'FOLD files from the FOLD specification, Origami Simulator and Rabbit Ear',
    homepage: 'https://github.com/edemaine/fold',
    credit: SOURCES.map((s) => s.credit).join('. '),
    sample: 'Every .fold file in each source\'s folder at the pinned commit.',
    sources,
    steps: [{ op: 'import' }, { op: 'fold-states' }, { op: 'write' }],
    entries,
};
writeFileSync(OUT, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${entries.length} entries`);
