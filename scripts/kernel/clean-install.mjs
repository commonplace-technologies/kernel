#!/usr/bin/env node
// The eleven packages installed the way a user installs them: from their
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
//      runs in headless Chromium (CLEAN_INSTALL_BROWSERS=chromium,firefox,webkit
//      for more engines). With it runs the user's program in
//      tests/where-users-run/userProgram.ts, in Node and in each browser, and
//      CLEAN_INSTALL_FINGERPRINTS=<dir> writes each runtime's answers there. Every entry, minified, is read by the import
//      scan of Vite 7 and older, whatever names the minifier gives (`of`).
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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCOPE = '@commonplace-technologies';
// In the order a user would add them: the kernel, the readers and writers
// that run on it, then the MCP server, which depends on the STEP and STL packages.
const PACKAGES = ['kernel', 'kernel-step', 'kernel-ifc', 'kernel-fold', 'kernel-stl', 'kernel-dxf', 'kernel-3dm', 'kernel-3mf', 'kernel-gltf', 'kernel-obj', 'kernel-civil', 'kernel-cityjson', 'kernel-mcp'];
const fail = (message) => { throw new Error(`clean-install: ${message}`); };
const log = (message) => console.log(`clean-install: ${message}`);

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const packedDir = flag('--packed');
const published = flag('--published');
const browser = !args.includes('--no-browser');
const keep = args.includes('--keep');
const browsers = (process.env.CLEAN_INSTALL_BROWSERS ?? 'chromium').split(',').map((b) => b.trim()).filter(Boolean);
const fingerprints = process.env.CLEAN_INSTALL_FINGERPRINTS && resolve(process.env.CLEAN_INSTALL_FINGERPRINTS);
if (fingerprints) mkdirSync(fingerprints, { recursive: true });
/** Where this runtime's answers are filed: `node-24-linux.json`, `firefox-146-darwin.json`. */
const runtimeTag = (engine, version) => `${engine}-${String(version).split('.')[0]}-${process.platform}`;
/** The user's program's answers from one runtime: fail on a wrong one, file them when asked. */
const takeProgram = (where, tag, result) => {
    if (!result || !Array.isArray(result.stages)) fail(`the user's program gave no answer in ${where}`);
    if (result.wrong.length > 0) fail(`the user's program is wrong in ${where}:\n${result.wrong.join('\n')}`);
    if (fingerprints) writeFileSync(join(fingerprints, `${tag}.json`), JSON.stringify({ runtime: where, stages: result.stages }, null, 1));
    log(`the user's program gave every closed-form answer in ${where} (${result.stages.length} stages)`);
};

const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')).packages;
const locked = (name) => lock[`node_modules/${name}`]?.version ?? fail(`${name} is not in package-lock.json`);
// playwright-core drives a Chromium it does not download; 1.63 matches the
// Chromium these scripts were first run against, and any recent one will do.
const TOOLS = [
    `typescript@${locked('typescript')}`, `esbuild@${locked('esbuild')}`, `vite@${locked('vite')}`,
    `@types/node@${locked('@types/node')}`, 'playwright-core@1.63.0',
    // The import scan bundled into Vite 5 to 7 (Vite 8 has a later one).
    'es-module-lexer@1.7.0',
];

// The temp folder by its long name: a Windows runner's is C:\Users\RUNNER~1\…,
// and Vite then reaches the kernel by both names and bundles it twice.
const work = mkdtempSync(join(realpathSync.native(tmpdir()), 'kernel-clean-install-'));
const project = join(work, 'project');
mkdirSync(project);
// On Windows npm and the commands in node_modules/.bin are .cmd files, which
// Node starts only through the shell.
const windows = process.platform === 'win32';
const npm = (...a) => execFileSync('npm', [...a, '--no-audit', '--no-fund', '--loglevel=error'], { cwd: project, stdio: 'inherit', shell: windows });
const run = (file, ...a) => execFileSync(file, a, { cwd: project, stdio: 'inherit', shell: windows && file !== process.execPath });
const bin = (name) => join(project, 'node_modules/.bin', windows ? `${name}.cmd` : name);

/**
 * es-module-lexer before 2.1 takes a variable named `of` for the keyword and
 * the `/` after it for the start of a regular expression, and can then stop at
 * valid code: a page's Vite build fails (kernel issue
 * https://github.com/commonplace-technologies/kernel/issues/1311). Which
 * constant a minifier names `of` depends on the whole page, so each constant
 * that is divided is tried under that name. In a minified bundle this large a
 * name of two or three letters is a module's; one letter is a function's own.
 */
async function scanEveryEntry(specifiers) {
    const { init, parse } = await import(pathToFileURL(join(project, 'node_modules/es-module-lexer/dist/lexer.js')).href);
    await init;
    const reads = (code) => { try { parse(code); return true; } catch { return false; } };
    if (reads('for(let n=0;n<of/2;n++)if(g(n/of).d(g(1-n/of))>t)f(")")')) fail('es-module-lexer reads `of/2` now: this scan checks nothing');
    writeFileSync(join(project, 'every-entry.mjs'), `${specifiers.map((e, i) => `import * as e${i} from '${e}';`).join('\n')}\nwindow.entries = [${specifiers.map((_, i) => `e${i}`).join(', ')}];\n`);
    run(bin('esbuild'), 'every-entry.mjs', '--bundle', '--minify', '--format=esm', '--platform=browser', '--target=es2022', '--splitting', '--outdir=every-entry', '--log-level=error');
    const broken = [];
    let tried = 0;
    for (const file of readdirSync(join(project, 'every-entry'))) {
        const code = readFileSync(join(project, 'every-entry', file), 'utf8');
        const divided = (name) => new RegExp(`(?<![\\w$.])${name}/(?=[\\w$(.])`, 'g');
        for (const name of new Set([...code.matchAll(divided('([A-Za-z_$][\\w$]{1,2})'))].map((m) => m[1]))) {
            tried++;
            const at = divided(name.replaceAll('$', '\\$'));
            if (!reads(code.replace(at, 'of/'))) broken.push(code.slice(Math.max(0, code.search(at) - 60), code.search(at) + 40));
        }
    }
    if (tried === 0) fail('found no divided constant in the minified entries');
    if (broken.length > 0) fail(`a page built with Vite 7 or older can fail on these divisions; multiply instead (0.5 * SAMPLES):\n${broken.join('\n')}`);
    log(`Vite's import scan reads all ${specifiers.length} entries with any of ${tried} divided constants named \`of\``);
}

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
                execFileSync('npm', ['pack', '--pack-destination', dir, '--loglevel=error'], { cwd: dist, stdio: ['ignore', 'ignore', 'inherit'], shell: windows });
            }
        }
        const tarballs = readdirSync(dir).filter((f) => f.endsWith('.tgz'));
        specs = PACKAGES.map((p) => {
            // The name, then the version's major.minor: `kernel-3mf-0.2.1.tgz` is not a tarball of `kernel`.
            const found = tarballs.filter((f) => new RegExp(`^commonplace-technologies-${p}-\\d+\\.\\d+\\.`).test(f));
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
    const kernelCopies = [];
    const findKernels = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const path = join(dir, entry.name);
            if (entry.name === 'kernel' && dirname(path).endsWith(SCOPE) && existsSync(join(path, 'package.json'))) kernelCopies.push(path);
            findKernels(path);
        }
    };
    findKernels(join(project, 'node_modules'));
    if (kernelCopies.length !== 1) fail(`the project holds ${kernelCopies.length} copies of the kernel: ${kernelCopies.join(', ')}`);
    const manifests = Object.fromEntries(PACKAGES.map((p) => [p, JSON.parse(readFileSync(join(project, 'node_modules', SCOPE, p, 'package.json'), 'utf8'))]));
    const versions = new Set(Object.values(manifests).map((m) => m.version));
    if (versions.size !== 1) fail(`the packages installed at more than one version: ${[...versions].join(', ')}`);
    const version = [...versions][0];
    if (published && version !== published) fail(`npm installed ${version}, not ${published}`);
    log(`installed the eleven packages at ${version}, one copy of the kernel, no three`);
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
    // Written against the model handle: a model is read through query and changed by verbs.
    writeFileSync(join(project, 'together.mjs'), `
import { Model, draw, loadKernel, offset, query, validate } from '${SCOPE}/kernel';
import { readStep, writeStep } from '${SCOPE}/kernel-step';
import { readStl, writeStl } from '${SCOPE}/kernel-stl';

/** @type {(ok: unknown, what: string) => asserts ok} */
const check = (ok, what) => { if (!ok) throw new Error(what); };
/** @type {(model: Model) => number} */
const volume = (model) => query(model).massProperties()?.volume ?? NaN;

/** A STEP file written, read, its model pushed by a kernel verb, written as STL and read back. */
export const together = async () => {
    await loadKernel();
    const box = new Model();
    const drawn = await draw.cuboid(box, { base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] }, height: 2 });
    check(drawn.ok, 'draw.cuboid was refused');
    const step = writeStep([{ model: box }], { name: 'box', units: 'mm', timestamp: new Date(0) });
    check(step.ok, 'writeStep refused the box');
    const read = await readStep(new TextEncoder().encode(step.text));
    if (!read.ok) throw new Error('readStep refused the file writeStep wrote: ' + read.error.message);
    check(read.bodies.length === 1, 'readStep read ' + read.bodies.length + ' bodies');
    const part = read.bodies[0].model;
    check(part instanceof Model, 'the STEP package made its model with a second copy of the kernel');
    const hit = query(part).pickFace([1, 1, 10], [0, 0, -1]);
    check(hit, 'the model read from STEP has no top face under the ray');
    const pushed = await offset(part, { mode: 'push', faceIds: [hit.faceId], distance: 1 });
    check(pushed.ok && Math.abs(volume(part) - 12) < 1e-9, 'push on the model read from STEP left volume ' + volume(part));
    check(validate(part, { expectClosed: true }).ok, 'the pushed model is not a valid closed solid');
    const stl = writeStl([{ model: part }]);
    check(stl.ok, 'writeStl refused the pushed model');
    const back = await readStl(stl.bytes);
    check(back.ok && back.bodies.length === 1, 'readStl did not read what writeStl wrote');
    const ratio = volume(back.bodies[0].model) / volume(part);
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

    // 3 and 4 again, larger: the user's program (tests/where-users-run/userProgram.ts), bundled for Node.
    writeFileSync(join(project, 'user-program.ts'), readFileSync(join(ROOT, 'tests/where-users-run/userProgram.ts'), 'utf8'));
    run(bin('esbuild'), 'user-program.ts', '--bundle', '--format=esm', '--platform=node', '--packages=external', '--outfile=user-program-node.mjs', '--log-level=error');
    writeFileSync(join(project, 'user-program-run.mjs'), `
import { writeFileSync } from 'node:fs';
import { runUserProgram } from './user-program-node.mjs';
writeFileSync('user-program-node.json', JSON.stringify(await runUserProgram()));
`);
    run(process.execPath, 'user-program-run.mjs');
    takeProgram(`Node ${process.version} on ${process.platform}`, runtimeTag('node', process.versions.node), JSON.parse(readFileSync(join(project, 'user-program-node.json'), 'utf8')));

    // 3. The MCP command, from node_modules/.bin, speaks MCP over stdio.
    const command = Object.keys(manifests['kernel-mcp'].bin ?? {})[0] ?? fail('the MCP package names no command');
    await new Promise((done, reject) => {
        const child = spawn(bin(command), [join(project, 'scene.json')], { cwd: project, stdio: ['pipe', 'pipe', 'inherit'], shell: windows });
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
import { runUserProgram } from './user-program.ts';
together().then((r) => runUserProgram().then((program) => ({ ...r, program })))
    .then((r) => { window.__result = { ok: true, ...r }; }, (e) => { window.__result = { ok: false, message: String(e && e.stack || e) }; });
`);
    writeFileSync(join(project, 'index.html'), '<!doctype html><meta charset="utf-8"><title>clean install</title><script type="module" src="./browser.mjs"></script>\n');
    run(bin('esbuild'), 'browser.mjs', '--bundle', '--format=esm', '--platform=browser', '--splitting', '--outdir=web-esbuild', '--log-level=error');
    writeFileSync(join(project, 'web-esbuild/index.html'), '<!doctype html><meta charset="utf-8"><script type="module" src="./browser.js"></script>\n');
    await scanEveryEntry(entries.filter((e) => !e.three && !e.json && !e.specifier.startsWith(`${SCOPE}/kernel-mcp`)).map((e) => e.specifier));
    writeFileSync(join(project, 'vite.config.mjs'), "export default { logLevel: 'error', build: { outDir: 'web-vite', target: 'es2022' } };\n");
    run(bin('vite'), 'build');
    if (browser) {
        const engines = await import(pathToFileURL(join(project, 'node_modules/playwright-core/index.mjs')).href);
        for (const engine of browsers) {
            if (!engines[engine]) fail(`CLEAN_INSTALL_BROWSERS names ${engine}; playwright-core drives chromium, firefox and webkit`);
            // Chromium from CLEAN_INSTALL_CHROME when set; every other engine where `playwright-core install` put it.
            const executablePath = engine === 'chromium' ? process.env.CLEAN_INSTALL_CHROME || undefined : undefined;
            const engineBrowser = await engines[engine].launch({ executablePath });
            const name = { chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit' }[engine];
            try {
                for (const dir of ['web-esbuild', 'web-vite']) {
                    const root = join(project, dir);
                    const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
                    const server = createServer((req, res) => {
                        const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
                        // Read the URL's slash, not the joined path's: Windows joins with `\`.
                        const file = join(root, pathname.endsWith('/') ? `${pathname}index.html` : pathname);
                        if (!file.startsWith(root) || !existsSync(file)) { res.writeHead(404).end(); return; }
                        res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
                    });
                    await new Promise((r) => server.listen(0, '127.0.0.1', r));
                    const page = await engineBrowser.newPage();
                    const errors = [];
                    page.on('pageerror', (e) => errors.push(String(e)));
                    try {
                        await page.goto(`http://127.0.0.1:${server.address().port}/`);
                        await page.waitForFunction(() => window.__result !== undefined, null, { timeout: 120_000 });
                        const result = await page.evaluate(() => window.__result);
                        if (!result.ok) fail(`${dir} in ${name}: ${result.message}`);
                        if (errors.length > 0) fail(`${dir} in ${name} threw: ${errors.join('; ')}`);
                        log(`${dir} ran in ${name} ${engineBrowser.version()}: STL of ${result.stlBytes} bytes, read back at ${result.ratio} of the volume`);
                        takeProgram(`${name} ${engineBrowser.version()} on ${process.platform}, ${dir}`, `${runtimeTag(engine, engineBrowser.version())}-${dir}`, result.program);
                    } finally {
                        await page.close();
                        server.close();
                    }
                }
            } finally {
                await engineBrowser.close();
            }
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
    log(`all eleven packages at ${version} installed clean and passed`);
} finally {
    if (keep) log(`kept ${work}`);
    else rmSync(work, { recursive: true, force: true });
}
