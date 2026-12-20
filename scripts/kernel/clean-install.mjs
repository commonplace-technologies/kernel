#!/usr/bin/env node
// The eight packages installed the way a user installs them: from their
// tarballs or from npm, into an empty project, with nothing of this
// repository linked in (kernel issue
// https://github.com/commonplace-technologies/kernel/issues/657).
//
//   npm run build:kernel && npm run test:clean-install          packs dist-kernel*/ first
//   node scripts/kernel/clean-install.mjs --packed packed/       the tarballs `npm pack` wrote
//   node scripts/kernel/clean-install.mjs --published 0.2.0      the versions on npm
//
// `scripts/kernel-package-smoke.mjs` links the built folders and this
// repository's own node_modules into its project, so a file the manifest's
// `files` leaves out, a dependency npm resolves differently, or two
// packages that do not install together pass it. Here npm does all of it:
//   1. Each package is installed by its own `npm install`, the kernel
//      first, then the rest one at a time, as a user adds them. One copy of
//      the kernel serves them all.
//   2. Every subpath of every package's `exports` is imported in Node and
//      gives names, and its `types` file is in the package.
//   3. Each entry starts: the kernel loads, the MCP command (from
//      node_modules/.bin, as npx runs it) answers initialize and lists tools.
//   4. Separately installed packages work together: a STEP file written,
//      read, its body edited by a kernel verb, written as STL and read back.
//   5. The same program, bundled for the browser by esbuild and by Vite,
//      runs in headless Chromium.
//   6. tsc type-checks the program and an import of every entry against
//      the shipped declarations, under `strict` with library checking on,
//      once with `"moduleResolution": "nodenext"` and once with `"bundler"`.
//   7. three is installed last, and the `./three` adapter entry imports.
//
// The tools (TypeScript, esbuild, Vite, three, playwright-core) come from
// npm at the versions in this repository's package-lock.json. Chromium is
// found at CLEAN_INSTALL_CHROME, else wherever playwright-core finds it;
// `--no-browser` skips step 5 and says so.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCOPE = '@commonplace-technologies';
// In the order a user would add them: the kernel, the readers and writers
// that run on it, then the MCP server, which depends on the STEP and STL packages.
const PACKAGES = ['kernel', 'kernel-step', 'kernel-ifc', 'kernel-fold', 'kernel-stl', 'kernel-dxf', 'kernel-civil', 'kernel-mcp'];
const fail = (message) => { throw new Error(`clean-install: ${message}`); };
const log = (message) => console.log(`clean-install: ${message}`);

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const packedDir = flag('--packed');
const published = flag('--published');
const browser = !args.includes('--no-browser');
const keep = args.includes('--keep');

const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')).packages;
const locked = (name) => lock[`node_modules/${name}`]?.version ?? fail(`${name} is not in package-lock.json`);
// playwright-core drives a Chromium it does not download; 1.63 matches the
// Chromium these scripts were first run against, and any recent one will do.
const TOOLS = [
    `typescript@${locked('typescript')}`, `esbuild@${locked('esbuild')}`, `vite@${locked('vite')}`,
    `@types/node@${locked('@types/node')}`, 'playwright-core@1.63.0',
];

const work = mkdtempSync(join(tmpdir(), 'kernel-clean-install-'));
const project = join(work, 'project');
mkdirSync(project);
const npm = (...a) => execFileSync('npm', [...a, '--no-audit', '--no-fund', '--loglevel=error'], { cwd: project, stdio: 'inherit' });
const run = (file, ...a) => execFileSync(file, a, { cwd: project, stdio: 'inherit' });
const bin = (name) => join(project, 'node_modules/.bin', name);

try {
    // What to install: one spec per package.
    let specs;
    if (published) {
        specs = PACKAGES.map((p) => `${SCOPE}/${p}@${published}`);
    } else {
        let dir = packedDir && resolve(packedDir);
        if (!dir) {
            dir = join(work, 'packed');
            mkdirSync(dir);
            for (const p of PACKAGES) {
                const dist = join(ROOT, p === 'kernel' ? 'dist-kernel' : `dist-${p}`);
                if (!existsSync(join(dist, 'package.json'))) fail(`${dist} is not built; run \`npm run build:kernel\` first`);
                execFileSync('npm', ['pack', '--pack-destination', dir, '--loglevel=error'], { cwd: dist, stdio: ['ignore', 'ignore', 'inherit'] });
            }
        }
        const tarballs = readdirSync(dir).filter((f) => f.endsWith('.tgz'));
        specs = PACKAGES.map((p) => {
            const found = tarballs.filter((f) => new RegExp(`^commonplace-technologies-${p}-\\d`).test(f));
            if (found.length !== 1) fail(`${dir} holds ${found.length} tarballs of ${p}, not one`);
            return join(dir, found[0]);
        });
    }

    // 1. Install, one package at a time.
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'clean-install-consumer', private: true, type: 'module' }, null, 2));
    for (const spec of specs) {
        log(`npm install ${spec.startsWith('/') ? spec.slice(spec.lastIndexOf('/') + 1) : spec}`);
        npm('install', spec);
    }
    if (existsSync(join(project, 'node_modules/three'))) fail('three was installed with the packages; it is an optional peer of the kernel');
    const kernelCopies = execFileSync('find', ['node_modules', '-path', `*/${SCOPE}/kernel/package.json`], { cwd: project, encoding: 'utf8' }).trim().split('\n');
    if (kernelCopies.length !== 1) fail(`the project holds ${kernelCopies.length} copies of the kernel: ${kernelCopies.join(', ')}`);
    const manifests = Object.fromEntries(PACKAGES.map((p) => [p, JSON.parse(readFileSync(join(project, 'node_modules', SCOPE, p, 'package.json'), 'utf8'))]));
    const versions = new Set(Object.values(manifests).map((m) => m.version));
    if (versions.size !== 1) fail(`the packages installed at more than one version: ${[...versions].join(', ')}`);
    const version = [...versions][0];
    if (published && version !== published) fail(`npm installed ${version}, not ${published}`);
    log(`installed the eight packages at ${version}, one copy of the kernel, no three`);
    npm('install', '--save-dev', ...TOOLS);

    // 2. Every export resolves, and its declarations are in the package.
    /** Each importable subpath of a package: `./materials/*.json` is every file it matches. */
    const subpaths = (p) => {
        const out = [];
        for (const [key, target] of Object.entries(manifests[p].exports)) {
            if (!key.includes('*')) { out.push({ key, target }); continue; }
            const [before, after] = key.slice(2).split('*');
            const dir = join(project, 'node_modules', SCOPE, p, dirname(before + 'x'));
            const matched = readdirSync(dir).filter((f) => f.endsWith(after));
            if (matched.length === 0) fail(`${p} exports ${key}, which matches no file`);
            for (const f of matched) out.push({ key: `./${dirname(before + 'x') === '.' ? '' : dirname(before + 'x') + '/'}${f}`, target });
        }
        return out;
    };
    const entries = [];
    for (const p of PACKAGES) {
        for (const { key, target } of subpaths(p)) {
            const specifier = `${SCOPE}/${p}${key === '.' ? '' : key.slice(1)}`;
            if (typeof target === 'object' && target.types && !existsSync(join(project, 'node_modules', SCOPE, p, target.types))) {
                fail(`${specifier} names the declarations ${target.types}, which the package does not hold`);
            }
            entries.push({ specifier, json: key.endsWith('.json'), three: key === './three' });
        }
    }
    writeFileSync(join(project, 'exports.mjs'), `
const entries = ${JSON.stringify(entries.filter((e) => !e.three))};
for (const { specifier, json } of entries) {
    const m = json ? await import(specifier, { with: { type: 'json' } }) : await import(specifier);
    const names = Object.keys(json ? m.default : m);
    if (names.length === 0) throw new Error(specifier + ' gives no names');
}
console.log('clean-install: imported ' + entries.length + ' entries, each with names');
`);
    run(process.execPath, 'exports.mjs');

    // 3 and 4. The kernel loads; a STEP body is read, edited by a verb, and written as STL.
    // Written against what 0.2 keeps: the mesh is read through kernelQuery and changed by verbs.
    writeFileSync(join(project, 'together.mjs'), `
import { HalfEdgeMesh, computeMassProperties, draw, kernelQuery, loadKernel, meshVerbContext, offset, validate } from '${SCOPE}/kernel';
import { readStep, writeStep } from '${SCOPE}/kernel-step';
import { readStl, writeStl } from '${SCOPE}/kernel-stl';

/** @type {(ok: unknown, what: string) => asserts ok} */
const check = (ok, what) => { if (!ok) throw new Error(what); };
/** @type {(mesh: HalfEdgeMesh) => number} */
const volume = (mesh) => computeMassProperties(mesh).volume ?? NaN;

/** A STEP file written, read, its body pushed by a kernel verb, written as STL and read back. */
export const together = async () => {
    await loadKernel();
    const box = new HalfEdgeMesh();
    const drawn = await draw.cuboid(meshVerbContext(box), { base: { shape: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] }, height: 2 });
    check(drawn.ok, 'draw.cuboid was refused');
    const step = writeStep([{ mesh: box }], { name: 'box', units: 'mm', timestamp: new Date(0) });
    check(step.ok, 'writeStep refused the box');
    const read = await readStep(new TextEncoder().encode(step.text));
    if (!read.ok) throw new Error('readStep refused the file writeStep wrote: ' + read.message);
    check(read.bodies.length === 1, 'readStep read ' + read.bodies.length + ' bodies');
    const part = read.bodies[0].mesh;
    check(part instanceof HalfEdgeMesh, 'the STEP package made its body with a second copy of the kernel');
    const hit = kernelQuery(part)?.pickFace([1, 1, 10], [0, 0, -1]);
    check(hit, 'the body read from STEP has no top face under the ray');
    const pushed = await offset(meshVerbContext(part), { mode: 'push', faceIds: [hit.faceId], distance: 1 });
    check(pushed.ok && Math.abs(volume(part) - 12) < 1e-9, 'push on the body read from STEP left volume ' + volume(part));
    check(validate(part, { expectClosed: true }).ok, 'the pushed body is not a valid closed solid');
    const stl = writeStl([{ mesh: part }]);
    check(stl.ok, 'writeStl refused the pushed body');
    const back = await readStl(stl.bytes);
    check(back.ok && back.bodies.length === 1, 'readStl did not read what writeStl wrote');
    const ratio = volume(back.bodies[0].mesh) / volume(part);
    check(Math.abs(ratio - 1) < 1e-9, 'the STL read back holds ' + ratio + ' of the pushed volume');
    return { stlBytes: stl.bytes.length, ratio };
};
`);
    writeFileSync(join(project, 'node-run.mjs'), `
import { together } from './together.mjs';
const { stlBytes, ratio } = await together();
console.log('clean-install: Node, STEP read, push, STL write of ' + stlBytes + ' bytes; STL read back at ' + ratio + ' of the volume');
`);
    run(process.execPath, 'node-run.mjs');

    // 3. The MCP command, from node_modules/.bin, speaks MCP over stdio.
    const command = Object.keys(manifests['kernel-mcp'].bin ?? {})[0] ?? fail('the MCP package names no command');
    await new Promise((done, reject) => {
        const child = spawn(bin(command), [join(project, 'scene.json')], { cwd: project, stdio: ['pipe', 'pipe', 'inherit'] });
        const timer = setTimeout(() => { child.kill(); reject(new Error(`clean-install: ${command} did not answer in 60 s`)); }, 60_000);
        const answers = new Map();
        createInterface({ input: child.stdout }).on('line', (line) => {
            const m = JSON.parse(line);
            answers.set(m.id, m);
            if (m.id === 1) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
            if (m.id === 2) {
                clearTimeout(timer);
                child.kill();
                const tools = m.result?.tools ?? [];
                if (!answers.get(1)?.result?.serverInfo || tools.length === 0) reject(new Error(`clean-install: ${command} answered ${JSON.stringify([...answers.values()]).slice(0, 400)}`));
                else { log(`${command} answered initialize and lists ${tools.length} tools`); done(); }
            }
        });
        child.on('error', reject);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'clean-install', version: '0' } } })}\n`);
    });

    // 5. The same program in a browser, bundled by esbuild and by Vite.
    writeFileSync(join(project, 'browser.mjs'), `
import { together } from './together.mjs';
together().then((r) => { window.__result = { ok: true, ...r }; }, (e) => { window.__result = { ok: false, message: String(e && e.stack || e) }; });
`);
    writeFileSync(join(project, 'index.html'), '<!doctype html><meta charset="utf-8"><title>clean install</title><script type="module" src="./browser.mjs"></script>\n');
    run(bin('esbuild'), 'browser.mjs', '--bundle', '--format=esm', '--platform=browser', '--splitting', '--outdir=web-esbuild', '--log-level=error');
    writeFileSync(join(project, 'web-esbuild/index.html'), '<!doctype html><meta charset="utf-8"><script type="module" src="./browser.js"></script>\n');
    writeFileSync(join(project, 'vite.config.mjs'), "export default { logLevel: 'error', build: { outDir: 'web-vite', target: 'es2022' } };\n");
    run(bin('vite'), 'build');
    if (browser) {
        const { chromium } = await import(join(project, 'node_modules/playwright-core/index.mjs'));
        const executablePath = process.env.CLEAN_INSTALL_CHROME || undefined;
        const chrome = await chromium.launch({ executablePath });
        try {
            for (const dir of ['web-esbuild', 'web-vite']) {
                const root = join(project, dir);
                const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
                const server = createServer((req, res) => {
                    const path = join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
                    const file = path.endsWith('/') ? join(path, 'index.html') : path;
                    if (!file.startsWith(root) || !existsSync(file)) { res.writeHead(404).end(); return; }
                    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
                });
                await new Promise((r) => server.listen(0, '127.0.0.1', r));
                const page = await chrome.newPage();
                const errors = [];
                page.on('pageerror', (e) => errors.push(String(e)));
                try {
                    await page.goto(`http://127.0.0.1:${server.address().port}/`);
                    await page.waitForFunction(() => window.__result !== undefined, null, { timeout: 120_000 });
                    const result = await page.evaluate(() => window.__result);
                    if (!result.ok) fail(`${dir} in Chromium: ${result.message}`);
                    if (errors.length > 0) fail(`${dir} in Chromium threw: ${errors.join('; ')}`);
                    log(`${dir} ran in Chromium ${chrome.version()}: STL of ${result.stlBytes} bytes, read back at ${result.ratio} of the volume`);
                } finally {
                    await page.close();
                    server.close();
                }
            }
        } finally {
            await chrome.close();
        }
    } else {
        log('--no-browser: the bundles were built, not run');
    }

    // 6. The declarations, under strict, as a Node project and as a bundled app.
    writeFileSync(join(project, 'entries.ts'), entries.filter((e) => !e.three && !e.json).map((e, i) => `import * as e${i} from '${e.specifier}';\nvoid e${i};\n`).join(''));
    for (const resolution of ['nodenext', 'bundler']) {
        writeFileSync(join(project, `tsconfig.${resolution}.json`), JSON.stringify({
            compilerOptions: {
                target: 'ES2022', module: resolution === 'nodenext' ? 'NodeNext' : 'ESNext', moduleResolution: resolution,
                lib: ['ES2022', 'DOM', 'DOM.Iterable'], types: ['node'],
                strict: true, noEmit: true, skipLibCheck: false, allowJs: true, checkJs: true,
            },
            files: ['entries.ts', 'together.mjs', 'node-run.mjs'],
        }, null, 2));
        run(bin('tsc'), '-p', `tsconfig.${resolution}.json`);
        log(`the declarations type-check under strict with moduleResolution ${resolution}`);
    }

    // 7. three, the optional peer, and the adapter entry that needs it.
    npm('install', `three@${locked('three')}`, `@types/three@${locked('@types/three')}`);
    const three = entries.find((e) => e.three) ?? fail('the kernel exports no ./three entry');
    writeFileSync(join(project, 'three.mjs'), `
import * as THREE from 'three';
import { toThreeVector3 } from '${three.specifier}';
if (!(toThreeVector3({ x: 1, y: 2, z: 3 }) instanceof THREE.Vector3)) throw new Error('toThreeVector3 did not make a three.js Vector3');
console.log('clean-install: ${three.specifier} ran with three ' + THREE.REVISION);
`);
    run(process.execPath, 'three.mjs');
    writeFileSync(join(project, 'tsconfig.three.json'), JSON.stringify({
        compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'nodenext', lib: ['ES2022', 'DOM'], types: [], strict: true, noEmit: true, skipLibCheck: false, allowJs: true, checkJs: true },
        files: ['three.mjs'],
    }));
    run(bin('tsc'), '-p', 'tsconfig.three.json');
    log(`all eight packages at ${version} installed clean and passed`);
} finally {
    if (keep) log(`kept ${work}`);
    else rmSync(work, { recursive: true, force: true });
}
