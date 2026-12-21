#!/usr/bin/env node
// Moves the sources from one `src/` tree into one folder per package
// (plan 132 W7), and rewrites every path that names a moved file.
//
//   node scripts/kernel/workspace-move.mjs --plan      # print the table and what it would rewrite
//   node scripts/kernel/workspace-move.mjs --write     # git mv, then rewrite paths
//
// Re-runnable on any branch made before the move: a file the branch adds
// is placed by the same rules. Where a path cannot be placed by rule, the
// script stops and names it.
//
// The table:
//   the kernel's members (eslint-rules/kernel-package.json), their tests and
//   helpers                                   src/<path>  -> packages/kernel/src/<path>
//   a package beside the kernel (STEP, IFC, FOLD, STL, DXF, civil): its
//   member folders and files, flattened      src/core/io/ifc/<path>, src/kernel-ifc/<path>,
//                                             src/core/ifcApi.ts -> packages/kernel-ifc/src/…
//     its README.md and EXPECTATIONS.md       -> packages/kernel-<name>/
//   the MCP server                            src/kernel-mcp/<path> -> packages/kernel-mcp/src/<path>
//   the repository's own tests (fuzz, corpus scenarios, setup files and the
//   checks of the repository as a whole)     src/<path> -> tests/<path>
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 30 });

/** Tests of the repository as a whole, which belong to no package. */
const REPO_TESTS = new Set([
    'src/core/apiOracleCalls.test.ts',
    'src/core/kernelPackage.guard.test.ts',
    'src/core/kernelRefusalsDoc.test.ts',
    'src/core/toleranceLiterals.test.ts',
]);
const REPO_TEST_DIRS = ['src/test-setup/', 'src/core/tests/', 'src/core/integration/'];
const PACKAGE_DOCS = /^src\/kernel(?:-[a-z]+)?\/[A-Z_]+\.md$/;

/** old path -> new path, for every tracked file under src/. */
export async function moveTable(root = ROOT) {
    const kp = await import(join(root, 'eslint-rules/kernel-package.mjs'));
    const files = git('ls-files', 'src').trim().split('\n').filter(Boolean);
    const owner = new Map();
    for (const f of kp.memberFiles(root)) owner.set(f, 'kernel');
    const besideRoots = new Map(); // package -> the old folders and files it flattens
    for (const p of kp.PACKAGES_BESIDE) {
        const g = kp.config[p.key];
        for (const f of kp.memberFiles(root, g)) owner.set(f, `kernel-${p.name}`);
        besideRoots.set(`kernel-${p.name}`, [...g.memberDirs.map((d) => `${d}/`), `src/kernel-${p.name}/`, ...g.memberFiles]);
    }
    const dirOwner = [
        ...kp.config.memberDirs.map((d) => [`${d}/`, 'kernel']),
        ...kp.PACKAGES_BESIDE.flatMap((p) => [...kp.config[p.key].memberDirs.map((d) => [`${d}/`, `kernel-${p.name}`]), [`src/kernel-${p.name}/`, `kernel-${p.name}`]]),
        ['src/kernel-mcp/', 'kernel-mcp'], ['src/kernel/', 'kernel'], ['src/api/', 'kernel'],
        ...REPO_TEST_DIRS.map((d) => [d, 'tests']),
    ].sort((a, b) => b[0].length - a[0].length);
    const unplaced = [];
    for (const f of files) {
        if (owner.has(f)) continue;
        if (REPO_TESTS.has(f)) { owner.set(f, 'tests'); continue; }
        const d = dirOwner.find(([p]) => f.startsWith(p));
        if (d) { owner.set(f, d[1]); continue; }
        // A test or helper is placed with the file it is named after (X.test.ts, X.y.test.ts → X.ts),
        // else with the kernel when it sits in a kernel folder.
        const dir = posix.dirname(f);
        const parts = posix.basename(f).split('.');
        let hit;
        for (let i = parts.length - 1; i >= 1 && !hit; i--) {
            const c = `${dir}/${parts.slice(0, i).join('.')}.ts`;
            if (c !== f && owner.has(c)) hit = owner.get(c);
        }
        if (!hit && /\.(test|testutil)\.ts$/.test(f) && (dir.startsWith('src/core') || dir.startsWith('src/kernel'))) hit = 'kernel';
        if (hit) owner.set(f, hit);
        else unplaced.push(f);
    }
    if (unplaced.length > 0) throw new Error(`workspace-move: no package for\n  ${unplaced.join('\n  ')}`);

    const table = new Map();
    for (const f of files) {
        const pkg = owner.get(f);
        let to;
        if (PACKAGE_DOCS.test(f)) to = `packages/${pkg}/${posix.basename(f)}`;
        else if (pkg === 'tests') to = `tests/${f.slice('src/'.length)}`;
        else if (pkg === 'kernel') to = `packages/kernel/src/${f.slice('src/'.length)}`;
        else if (pkg === 'kernel-mcp') to = `packages/kernel-mcp/src/${f.slice('src/kernel-mcp/'.length)}`;
        else {
            const roots = besideRoots.get(pkg) ?? [];
            const r = roots.filter((x) => (x.endsWith('/') ? f.startsWith(x) : f === x || f.startsWith(x.replace(/\.ts$/, '.')))).sort((a, b) => b.length - a.length)[0];
            // A listed file (src/core/ifcApi.ts) and its tests keep their own names; a folder's files keep their path under it.
            const rest = r === undefined ? f.slice('src/'.length) : r.endsWith('/') ? f.slice(r.length) : posix.basename(f);
            to = `packages/${pkg}/src/${rest}`;
        }
        table.set(f, to);
    }
    const seen = new Map();
    for (const [from, to] of table) {
        if (seen.has(to)) throw new Error(`workspace-move: ${from} and ${seen.get(to)} would both be ${to}`);
        seen.set(to, from);
    }
    return table;
}

const CODE = /\.(?:ts|tsx|mts|cts|mjs|cjs|js)$/;
const TEXT = /\.(?:md|json|yml|yaml|py|wl|sh|html|css|txt)$|(?:^|\/)\.gitignore$/;
const EXTS = ['', '.ts', '.tsx', '.mts', '.mjs', '.js', '.d.ts', '/index.ts'];

/**
 * What an old repo path becomes: a file by the table, a folder when all its
 * files move under one new folder. `undefined` when the path is not ours;
 * `null` when it is a folder whose files go to more than one place.
 */
function mapper(table, tracked) {
    const dirs = new Map();
    for (const f of tracked) {
        let d = posix.dirname(f);
        while (d !== '.') { if (!dirs.has(d)) dirs.set(d, []); dirs.get(d).push(f); d = posix.dirname(d); }
    }
    const dirMemo = new Map();
    const mapDir = (d) => {
        if (dirMemo.has(d)) return dirMemo.get(d);
        let out = null;
        const files = dirs.get(d);
        const first = table.get(files[0]) ?? files[0];
        const rest0 = files[0].slice(d.length);
        if (first.endsWith(rest0)) {
            const to = first.slice(0, first.length - rest0.length);
            if (files.every((f) => (table.get(f) ?? f) === to + f.slice(d.length))) out = to;
        }
        dirMemo.set(d, out);
        return out;
    };
    /** @returns {{ to: string } | null | undefined} the new spelling of `path` (repo-relative, as written) */
    return (path) => {
        const bare = path.replace(/\/+$/, '');
        for (const ext of EXTS) {
            const f = bare + ext;
            if (table.has(f)) {
                const to = table.get(f);
                return { to: ext === '' ? to : to.slice(0, to.length - ext.length) };
            }
            if (ext === '' && tracked.has(f)) return { to: f };
        }
        if (bare.endsWith('.js') && table.has(bare.replace(/\.js$/, '.ts'))) return { to: table.get(bare.replace(/\.js$/, '.ts')).replace(/\.ts$/, '.js') };
        if (dirs.has(bare)) {
            const to = mapDir(bare);
            return to === null ? null : { to: to + (path.endsWith('/') ? '/' : '') };
        }
        return undefined;
    };
}

const relFrom = (fromDir, to) => {
    let r = posix.relative(fromDir, to);
    if (!r.startsWith('.')) r = `./${r}`;
    return r;
};

/**
 * Rewrites, in every tracked text file, the paths that name a moved file:
 * relative specifiers and paths in code (resolved from where the file was),
 * and repo-rooted paths (`src/…`, also written `../src/…` from a folder)
 * anywhere. Returns what it could not place.
 */
export function rewritePaths(table, { write }) {
    const inverse = new Map([...table].map(([a, b]) => [b, a]));
    const trackedNow = git('ls-files').trim().split('\n');
    const trackedOld = new Set(trackedNow.map((f) => inverse.get(f) ?? f));
    const map = mapper(table, trackedOld);
    // every folder of the old tree, the root as '.'
    const oldDirs = new Set(['.']);
    for (const f of trackedOld) for (let d = posix.dirname(f); d !== '.'; d = posix.dirname(d)) oldDirs.add(d);
    /** Where a resolved old path is now: a moved file or folder, or itself when it did not move. */
    const place = (target) => {
        const m = map(target);
        if (m !== undefined) return m;
        const bare = target.replace(/\/+$/, '') || '.';
        if (oldDirs.has(bare) || trackedOld.has(bare)) return { to: bare === '.' ? '.' : target };
        return undefined;
    };
    const unplaced = [];
    let changedFiles = 0;
    for (const now of trackedNow) {
        if (!CODE.test(now) && !TEXT.test(now)) continue;
        if (now === 'scripts/kernel/workspace-move.mjs' || now === 'package-lock.json' || now.startsWith('test-models/') && !now.endsWith('.md')) continue;
        const abs = join(ROOT, now);
        if (!existsSync(abs) || statSync(abs).size > 4e6) continue;
        const old = inverse.get(now) ?? now;
        const text = readFileSync(abs, 'utf8');
        // 1. relative paths, resolved from the file's old folder
        const code = CODE.test(now);
        let out = text.replace(/(['"`(])(\.{1,2}\/[^'"`)\s]*)(?=['"`)])/g, (whole, q, spec, at, all) => {
            if (spec.includes('${')) {
                // the folder before the first interpolation: `../../materials/${name}.json`
                const cut = spec.lastIndexOf('/', spec.indexOf('${'));
                if (cut <= 0) return whole;
                const head = spec.slice(0, cut);
                const target = posix.normalize(posix.join(posix.dirname(old), head));
                if (target.startsWith('..')) return whole;
                const m = place(target);
                if (m === null) { unplaced.push(`${now}: ${spec}`); return whole; }
                if (!m) return whole;
                if (now === old && (m.to === '.' ? '.' : m.to.replace(/\/$/, '')) === target) return whole;
                const next = relFrom(posix.dirname(now), m.to === '.' ? '.' : m.to.replace(/\/$/, ''));
                const strip = (x) => posix.normalize(x).replace(/\/+$/, '');
                if (strip(posix.join(posix.dirname(now), next)) === strip(posix.join(posix.dirname(now), head))) return whole;
                return q + next + spec.slice(cut);
            }
            // in prose, only a link's target is a path (`./core` in backticks is an export)
            if (now.endsWith('.md') && q !== '(') return whole;
            // a path inside another string (a fixture of source text) is content, not a path of this file
            if (code && q !== '"' && (all.slice(all.lastIndexOf('\n', at) + 1, at).split('"').length - 1) % 2 === 1) return whole;
            const target = posix.normalize(posix.join(posix.dirname(old), spec));
            if (target.startsWith('..')) return whole;
            const m = place(target);
            if (m === null) { unplaced.push(`${now}: ${spec}`); return whole; }
            if (!m) return whole;
            const suffix = spec.endsWith('/') && !m.to.endsWith('/') ? '/' : '';
            let next = relFrom(posix.dirname(now), m.to === '.' ? '.' : m.to.replace(/\/$/, '')) + suffix + (m.to.endsWith('/') ? '/' : '');
            next = next.replace(/\/\/$/, '/');
            // keep a specifier that did not change in meaning as it was written
            if (posix.normalize(posix.join(posix.dirname(now), next)) === posix.normalize(posix.join(posix.dirname(now), spec))) return whole;
            return q + next;
        });
        // 1b. a folder reached by path segments: join(__dirname, '..', '..')
        out = out.replace(/((?:__dirname|import\.meta\.dirname|dirname\(fileURLToPath\(import\.meta\.url\)\)|fileURLToPath\(new URL\('\.', import\.meta\.url\)\))\s*,\s*)('\.\.'(?:\s*,\s*'\.\.')*)(?!\s*,\s*'\.\.')/g, (whole, base, segs) => {
            if (now === old) return whole;
            const ups = segs.split(',').length;
            const target = posix.normalize(posix.join(posix.dirname(old), ...Array(ups).fill('..')));
            if (target.startsWith('..')) return whole;
            const m = place(target);
            if (m === null) { unplaced.push(`${now}: ${segs} (from ${posix.dirname(old)})`); return whole; }
            if (!m) return whole;
            const rel = posix.relative(posix.dirname(now), m.to === '.' ? '.' : m.to.replace(/\/$/, ''));
            return base + (rel === '' ? "'.'" : rel.split('/').map((x) => `'${x}'`).join(', '));
        });
        // 2. repo-rooted paths: src/… (also ../src/…, ./src/…)
        out = out.replace(/(?<![\w.@/-])((?:\.\.?\/)*)(src\/[\w./*{},-]*[\w*}])(?![\w$-])/g, (whole, lead, path) => {
            const glob = path.search(/[*{]/);
            const head = glob === -1 ? path : path.slice(0, path.lastIndexOf('/', glob));
            const tail = glob === -1 ? '' : path.slice(head.length);
            // a line:column suffix (src/x.ts:12) is not part of the path
            const lc = glob === -1 ? head.match(/^(.*?\.\w+)((?::\d+)+)$/) : null;
            const p = lc ? lc[1] : head;
            const m = map(p);
            if (m === undefined) return whole;
            if (m === null) { unplaced.push(`${now}: ${path}`); return whole; }
            const to = lead && lead.startsWith('..') ? m.to : m.to; // rooted: same depth from its folder
            return lead + to + (lc ? lc[2] : '') + tail;
        });
        if (out !== text) {
            changedFiles++;
            if (write) writeFileSync(abs, out);
        }
    }
    return { unplaced, changedFiles };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    const table = await moveTable();
    if (process.argv.includes('--plan')) {
        const counts = {};
        for (const to of table.values()) { const k = to.split('/').slice(0, to.startsWith('tests/') ? 1 : 2).join('/'); counts[k] = (counts[k] ?? 0) + 1; }
        console.log(counts);
        for (const [from, to] of table) if (process.argv.includes('--all') || !to.startsWith('packages/kernel/src/')) console.log(`${from} -> ${to}`);
    }
    if (process.argv.includes('--write')) {
        for (const [from, to] of table) {
            execFileSync('mkdir', ['-p', posix.dirname(join(ROOT, to))]);
            git('mv', from, to);
        }
        execFileSync('find', [join(ROOT, 'src'), '-type', 'd', '-empty', '-delete']);
        const { unplaced, changedFiles } = rewritePaths(table, { write: true });
        console.log(`workspace-move: moved ${table.size} files, rewrote paths in ${changedFiles} files`);
        if (unplaced.length > 0) {
            console.log(`paths naming a folder split across packages (edit by hand):\n  ${[...new Set(unplaced)].join('\n  ')}`);
        }
    }
}
