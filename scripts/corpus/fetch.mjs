#!/usr/bin/env node
// Fetch a corpus suite's models into the cache (test-models/corpus/README.md):
//
//   node scripts/corpus/fetch.mjs <suite> [<suite> …] [--drop-archives]
//
// Reads test-models/corpus/<suite>/manifest.json and puts each entry's
// file at $CORPUS_CACHE/<suite>/<file> (default ~/.cache/kernel-corpus).
// An entry is fetched from its own URL, or extracted from the suite's
// archive (downloaded once into $CORPUS_CACHE/.archive/; --drop-archives
// removes it once its members are out, as CI does to keep its cache to
// the models). An archive may hold another (`archive.inner`), from which
// the members are taken. Every file is checked against the SHA-256 the
// manifest pins; a mismatch is an error and the file is removed. The
// models are never committed: the manifest holds their names, their
// hashes and where they come from.
//
// A suite made rather than fetched (its manifest names a `generator`,
// such as occt-boolean) is skipped with a word.
//
// A source that does not answer (a network error, or HTTP 429 or 5xx,
// after three tries) is not the kernel's failure. When $CORPUS_MIRROR is
// set, the file is asked of it next, at $CORPUS_MIRROR/<suite>/<file>
// (an archive's members each by its own file; $CORPUS_MIRROR_TOKEN as a
// bearer token when set; a mirror on api.github.com is a repository's
// contents, asked for raw); the pinned
// SHA-256 is checked whichever answered. When neither answers, the suite
// is marked `source down` ($CORPUS_CACHE/<suite>/.source-down holds why)
// and this exits 0 for it: run.mjs then reports the suite skipped, not
// failed. A wrong file, or a source that refuses (HTTP 4xx), is still an
// error.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const SUITES = resolve(dirname(fileURLToPath(import.meta.url)), '../../test-models/corpus');
const args = process.argv.slice(2);
const dropArchives = args.includes('--drop-archives');
const suites = args.filter((a) => !a.startsWith('--'));
const cacheRoot = resolve(process.env.CORPUS_CACHE ?? join(homedir(), '.cache', 'kernel-corpus'));
if (!suites.length) {
    console.error('usage: node scripts/corpus/fetch.mjs <suite> [<suite> …] [--drop-archives]');
    process.exit(2);
}

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** A source that did not answer: tried again, then the mirror, then the suite is skipped. */
class SourceDown extends Error {}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function downloadFrom(url, to, headers = {}) {
    let res;
    for (let attempt = 1; ; attempt++) {
        try {
            res = await fetch(url, { redirect: 'follow', headers });
        } catch (err) {
            res = null;
            if (attempt === 3) throw new SourceDown(`${url}: ${err.cause?.code ?? err.message}`);
        }
        if (res && res.ok && res.body) break;
        if (res && res.status !== 429 && res.status < 500) throw new Error(`${url}: HTTP ${res.status}`);
        if (attempt === 3) throw new SourceDown(`${url}: HTTP ${res?.status ?? 'no answer'}`);
        await pause(5000 * attempt);
    }
    mkdirSync(dirname(to), { recursive: true });
    const part = `${to}.part`;
    await pipeline(Readable.fromWeb(res.body), createWriteStream(part));
    renameSync(part, to);
}

/** The mirror's copy of `suite`/`name` into `to`. A mirror on the GitHub API (a repository's contents) is asked for the file's bytes. */
async function fromMirror(suite, name, to) {
    const mirror = process.env.CORPUS_MIRROR.replace(/\/$/, '');
    const token = process.env.CORPUS_MIRROR_TOKEN;
    const headers = {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(mirror.startsWith('https://api.github.com/') ? { Accept: 'application/vnd.github.raw' } : {}),
    };
    await downloadFrom(`${mirror}/${suite}/${name.split('/').map(encodeURIComponent).join('/')}`, to, headers);
}

/** `url` into `to`; where its source does not answer, the mirror's copy of `suite`/`name`, when a mirror is set. */
async function download(url, to, suite, name) {
    try {
        await downloadFrom(url, to);
    } catch (err) {
        if (!(err instanceof SourceDown) || !process.env.CORPUS_MIRROR) throw err;
        console.error(`${err.message}; asking the mirror`);
        try {
            await fromMirror(suite, name, to);
        } catch (again) {
            throw again instanceof SourceDown ? new SourceDown(`${err.message}; mirror: ${again.message}`) : again;
        }
    }
}

/** Extract `members` of `archive` into `into` (a .zip, a .7z, or anything tar reads). */
function extract(archive, members, into) {
    const list = join(into, '.members');
    writeFileSync(list, `${members.join('\n')}\n`);
    const lower = archive.toLowerCase();
    const io = { stdio: ['ignore', 'ignore', 'inherit'] };
    let r;
    if (lower.endsWith('.zip')) r = spawnSync('unzip', ['-q', '-o', archive, ...members, '-d', into], io);
    else if (lower.endsWith('.7z')) {
        r = spawnSync('7z', ['x', '-y', `-o${into}`, archive, `@${list}`], io);
        if (r.error) {
            // No 7z tool: py7zr from $CORPUS_PYTHON (pip install py7zr).
            const py = 'import py7zr, sys\nwith py7zr.SevenZipFile(sys.argv[1]) as z:\n    z.extract(path=sys.argv[2], targets=open(sys.argv[3]).read().split())\n';
            r = spawnSync(process.env.CORPUS_PYTHON ?? 'python3', ['-I', '-c', py, archive, into, list], io);
        }
    } else r = spawnSync('tar', ['-xf', archive, '-C', into, '-T', list], io);
    if (r.status !== 0) console.error(`extracting ${archive} exited ${r.status}; going on with what came out`);
}

async function fetchSuite(suite) {
    const manifestPath = join(SUITES, suite, 'manifest.json');
    if (!existsSync(manifestPath)) { console.error(`${suite}: no manifest at ${manifestPath}`); return 1; }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (manifest.generator) { console.error(`${suite}: made, not fetched: ${manifest.generator}`); return 0; }
    const root = join(cacheRoot, suite);
    mkdirSync(root, { recursive: true });
    const todo = manifest.entries.filter((e) => !existsSync(join(root, e.file)) || sha256(join(root, e.file)) !== e.sha256);
    let failed = 0;

    const down = [];
    const marker = join(root, '.source-down');

    const fromArchive = todo.filter((e) => e.member);
    if (fromArchive.length) {
        const a = manifest.archive;
        const archive = join(cacheRoot, '.archive', a.file);
        let have = existsSync(archive) && sha256(archive) === a.sha256;
        if (!have) {
            console.error(`${suite}: downloading ${a.url} …`);
            try {
                await downloadFrom(a.url, archive);
                if (sha256(archive) !== a.sha256) { console.error(`${suite}: ${a.file} is not the pinned ${a.sha256}`); rmSync(archive); return 1; }
                have = true;
            } catch (err) {
                if (!(err instanceof SourceDown)) throw err;
                if (!process.env.CORPUS_MIRROR) down.push(err.message);
                else {
                    // The mirror holds the members, not the archive: each is asked for by its file.
                    console.error(`${err.message}; asking the mirror for its ${fromArchive.length} members`);
                    for (const e of fromArchive) {
                        try {
                            await fromMirror(suite, e.file, join(root, e.file));
                        } catch (again) {
                            if (!(again instanceof SourceDown)) { console.error(`${e.id}: ${again.message}`); failed++; continue; }
                            down.push(`${err.message}; mirror: ${again.message}`);
                            break;
                        }
                    }
                }
            }
        }
        if (have) {
            // Extract beside the cache, not in the system temp folder: the members are renamed into the cache.
            const tmp = mkdtempSync(join(root, '.extract-'));
            try {
                let from = archive;
                if (a.inner) {
                    extract(archive, [a.inner], tmp);
                    from = join(tmp, a.inner);
                }
                extract(from, fromArchive.map((e) => e.member), tmp);
                for (const e of fromArchive) {
                    const got = join(tmp, e.member);
                    if (!existsSync(got)) { console.error(`${e.id}: ${e.member} is not in the archive`); failed++; continue; }
                    mkdirSync(dirname(join(root, e.file)), { recursive: true });
                    renameSync(got, join(root, e.file));
                }
            } finally {
                rmSync(tmp, { recursive: true, force: true });
            }
            if (dropArchives) rmSync(archive, { force: true });
        }
    }
    for (const e of todo.filter((e) => !e.member)) {
        try {
            await download(e.url, join(root, e.file), suite, e.file);
        } catch (err) {
            if (err instanceof SourceDown) { down.push(`${e.id}: ${err.message}`); continue; }
            console.error(`${e.id}: ${err.message}`);
            failed++;
        }
    }
    let ready = 0;
    for (const e of manifest.entries) {
        const p = join(root, e.file);
        if (!existsSync(p)) continue;
        if (sha256(p) === e.sha256) ready++;
        else { console.error(`${e.id}: not the pinned sha256; removed`); rmSync(p); failed++; }
    }
    console.error(`${suite}: ${ready} of ${manifest.entries.length} in ${root}${failed ? `, ${failed} failed` : ''}`);
    if (down.length) {
        // Not the kernel's failure: run.mjs reports the cases left out as skipped, source down.
        writeFileSync(marker, `${down.join('\n')}\n`);
        console.error(`${suite}: source down, ${manifest.entries.length - ready} models not fetched (skipped, not failed):\n  ${down.slice(0, 5).join('\n  ')}`);
        if (process.env.GITHUB_ACTIONS) console.log(`::warning title=${suite}: source down::${down[0]}`);
    } else rmSync(marker, { force: true });
    return failed ? 1 : 0;
}

let status = 0;
for (const s of suites) status |= await fetchSuite(s);
process.exit(status);
