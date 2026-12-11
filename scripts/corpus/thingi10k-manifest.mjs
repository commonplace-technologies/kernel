#!/usr/bin/env node
// Write the `thingi10k` suite's manifest (test-models/corpus/thingi10k/manifest.json)
// from Thingi10K's own metadata, at the dataset commit pinned below:
//
//   node scripts/corpus/thingi10k-manifest.mjs
//
// The sample: meshes under a license that lets anyone use them for any
// purpose (CC BY, CC BY-SA, public domain, BSD), from the categories of
// made things (tools, gadgets, household, hobby, learning, 3D printing),
// of no more than 40,000 triangles. Of those, 80 that Thingi10K finds
// clean (closed, manifold, one piece, no degenerate triangle) and 20 that
// it does not, spread evenly over the file ids. Each file is fetched by
// its URL at the pinned commit and pinned by its SHA-256; nothing is
// copied into this repository.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../../test-models/corpus/thingi10k/manifest.json');
const COMMIT = '2d5d3b2f3cd3711028ad75b12788c13b25559ec6';
const BASE = `https://huggingface.co/datasets/Thingi10K/Thingi10K/resolve/${COMMIT}`;
const LICENSES = new Set(['Creative Commons - Attribution', 'Creative Commons - Attribution - Share Alike', 'Public Domain', 'Creative Commons - Public Domain Dedication', 'BSD License']);
const CATEGORIES = new Set(['tools', 'gadgets', '3d-printing', 'hobby', 'household', 'learning']);
const MAX_TRIANGLES = 40000;
const CLEAN = 80;
const UNCLEAN = 20;
const cache = join(process.env.CORPUS_CACHE ?? join(homedir(), '.cache', 'kernel-corpus'), 'thingi10k');

/** A CSV file's rows as objects (the metadata quotes fields that hold commas). */
function csv(text) {
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
        } else if (c === '"') quoted = true;
        else if (c === ',') { row.push(field); field = ''; } else if (c === '\n' || c === '\r') {
            if (c === '\r' && text[i + 1] === '\n') i++;
            row.push(field); field = '';
            if (row.length > 1 || row[0] !== '') rows.push(row);
            row = [];
        } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    const [head, ...body] = rows;
    return body.map((r) => Object.fromEntries(head.map((h, k) => [h, r[k]])));
}

const get = async (path) => {
    const res = await fetch(`${BASE}/${path}`);
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
};
const text = async (path) => new TextDecoder().decode(await get(path));

const things = new Map(csv(await text('metadata/contextual_data.csv')).map((r) => [r['Thing ID'], r]));
const geometry = new Map(csv(await text('metadata/geometry_data.csv')).map((r) => [r.file_id, r]));
const files = csv(await text('metadata/input_summary.csv'));
const clean = [], unclean = [];
for (const f of files) {
    const thing = things.get(f['Thing ID']), g = geometry.get(f.ID);
    if (!thing || !g || !LICENSES.has(f.License) || !CATEGORIES.has(thing.Category) || Number(g.num_faces) > MAX_TRIANGLES) continue;
    const ok = ['Closed', 'Edge manifold', 'Vertex manifold', 'No degenerate faces', 'Single Component'].every((k) => f[k] === 'TRUE');
    (ok ? clean : unclean).push({ f, thing, g });
}
const spread = (list, n) => {
    const sorted = list.sort((a, b) => Number(a.f.ID) - Number(b.f.ID));
    return Array.from({ length: Math.min(n, sorted.length) }, (_, k) => sorted[Math.floor((k * sorted.length) / n)]);
};
mkdirSync(cache, { recursive: true });
const entries = [];
for (const { f, thing, g } of [...spread(clean, CLEAN), ...spread(unclean, UNCLEAN)].sort((a, b) => Number(a.f.ID) - Number(b.f.ID))) {
    const bytes = await get(`raw_meshes/${f.ID}.stl`);
    writeFileSync(join(cache, `${f.ID}.stl`), bytes);
    entries.push({
        id: f.ID,
        file: `${f.ID}.stl`,
        url: `${BASE}/raw_meshes/${f.ID}.stl`,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        bytes: bytes.length,
        kind: 'stl',
        thing: f['Thing ID'],
        name: thing.Name.trim(),
        author: thing.Author,
        license: f.License,
        category: thing.Category,
        triangles: Number(g.num_faces),
        clean: f.Closed === 'TRUE' && f['Single Component'] === 'TRUE' && f['Edge manifold'] === 'TRUE',
    });
}
const manifest = {
    suite: 'thingi10k',
    title: 'Thingi10K 3D-printing meshes',
    homepage: 'https://ten-thousand-models.appspot.com',
    credit: 'Zhou and Jacobson, Thingi10K: A Dataset of 10,000 3D-Printing Models, arXiv:1605.04797 (2016). Each model is its Thingiverse designer\'s, under the license its entry names.',
    sample: `Thingi10K at ${COMMIT} (Hugging Face); CC BY, CC BY-SA, public domain and BSD meshes from the made-things categories, at most ${MAX_TRIANGLES} triangles; ${CLEAN} clean and ${UNCLEAN} not, spread evenly over the file ids.`,
    steps: [{ op: 'import' }, { op: 'stl-fit' }],
    entries,
};
mkdirSync(dirname(OUT), { recursive: true });
// One line an entry, as the other suites' manifests.
const { entries: list, ...head } = manifest;
const top = JSON.stringify(head, null, 1).slice(0, -2);
writeFileSync(OUT, `${top},\n "entries": [\n${list.map((e) => `  ${JSON.stringify(e)}`).join(',\n')}\n ]\n}\n`);
console.log(`${entries.length} entries (${clean.length} clean and ${unclean.length} not to choose from)`);
