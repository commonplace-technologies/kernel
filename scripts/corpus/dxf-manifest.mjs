#!/usr/bin/env node
// Write the `dxf` suite's manifest (test-models/corpus/dxf/manifest.json)
// from clones of its three sources, each at the commit the manifest pins:
//
//   node scripts/corpus/dxf-manifest.mjs <ezdxf clone> <dxf-parser clone> <LibreCAD clone>
//
// Every `.dxf` file under each source's folders is an entry, apart from
// LibreCAD's library, of which every 13th file (sorted by path) is one.
// Each is fetched by its raw GitHub URL at that commit and pinned by its
// SHA-256. Nothing is copied into this repository: LibreCAD's library is
// GPL-2.0.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../../test-models/corpus/dxf/manifest.json');
const SOURCES = [
    { id: 'ezdxf', repo: 'mozman/ezdxf', folders: ['examples_dxf', 'integration_tests/data'], every: 1, license: 'MIT', credit: 'ezdxf example and test files, Manfred Moitzi, MIT license (made with AutoCAD, BricsCAD and other programs)' },
    { id: 'dxf-parser', repo: 'gdsestimating/dxf-parser', folders: ['test/data', 'samples/data'], every: 1, license: 'MIT', credit: 'dxf-parser test files, GDS Storefront Estimating, MIT license' },
    { id: 'librecad', repo: 'LibreCAD/LibreCAD', folders: ['librecad/support/library'], every: 13, license: 'GPL-2.0', credit: 'LibreCAD part library, the LibreCAD project, GPL-2.0 (fetched to test against, never copied here)' },
];
const clones = process.argv.slice(2);
if (clones.length !== SOURCES.length) {
    console.error('usage: node scripts/corpus/dxf-manifest.mjs <ezdxf clone> <dxf-parser clone> <LibreCAD clone>');
    process.exit(2);
}
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : /\.dxf$/i.test(e.name) ? [join(d, e.name)] : []));
const entries = [];
const sources = SOURCES.map((s, k) => {
    const root = clones[k];
    const commit = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const files = s.folders.flatMap((f) => (existsSync(join(root, f)) ? walk(join(root, f)) : [])).map((p) => p.slice(root.length + 1));
    files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const [i, rel] of files.entries()) {
        if (i % s.every !== 0) continue;
        const bytes = readFileSync(join(root, rel));
        const name = rel.replace(/\.dxf$/i, '').replace(/[^A-Za-z0-9/_-]+/g, '-').toLowerCase();
        entries.push({
            id: `${s.id}/${name}`,
            file: `${s.id}/${name}.dxf`,
            url: `https://raw.githubusercontent.com/${s.repo}/${commit}/${rel.split('/').map(encodeURIComponent).join('/')}`,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            bytes: bytes.length,
            kind: 'dxf',
        });
    }
    return { id: s.id, repo: `https://github.com/${s.repo}`, commit, folders: s.folders, license: s.license };
});
const manifest = {
    suite: 'dxf',
    title: 'DXF drawings from ezdxf, dxf-parser and LibreCAD',
    homepage: 'https://ezdxf.mozman.at',
    credit: SOURCES.map((s) => s.credit).join('. '),
    sample: 'Every .dxf file in the ezdxf and dxf-parser folders at the pinned commit, and every 13th of LibreCAD\'s part library.',
    sources,
    steps: [{ op: 'import' }, { op: 'dxf-draw' }, { op: 'write' }],
    entries,
};
writeFileSync(OUT, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${entries.length} entries`);
