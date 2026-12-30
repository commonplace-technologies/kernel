#!/usr/bin/env node
// The MCP server package run the way an MCP host runs it:
//
//   npm run build:kernel && node scripts/kernel-mcp-smoke.mjs
//
// Makes an empty project in a temp directory whose node_modules holds the
// three built packages and the packages their manifests name, and nothing
// else of this repo. Then starts the package's command on a new scene file,
// speaks MCP to it over stdio (initialize, list the tools, build a box with a
// hole, look at it, export STEP, save) and checks each answer and file.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DISTS = ['dist-kernel', 'dist-kernel-step', 'dist-kernel-stl', 'dist-kernel-obj', 'dist-kernel-mcp'];
for (const dist of DISTS) {
    if (!existsSync(join(ROOT, dist, 'package.json'))) {
        console.error(`kernel-mcp-smoke: ${dist}/ is not built; run \`npm run build:kernel\` first.`);
        process.exit(1);
    }
}
const project = mkdtempSync(join(tmpdir(), 'kernel-mcp-'));
const modules = join(project, 'node_modules');
const fail = (message) => { throw new Error(`kernel-mcp-smoke: ${message}`); };

try {
    const deps = new Set();
    for (const dist of DISTS) {
        const manifest = JSON.parse(readFileSync(join(ROOT, dist, 'package.json'), 'utf8'));
        // Copied, not linked: Node resolves a linked package's imports from its real path.
        cpSync(join(ROOT, dist), join(modules, manifest.name), { recursive: true });
        for (const d of [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})]) deps.add(d);
    }
    for (const dep of deps) {
        if (existsSync(join(modules, dep))) continue;
        mkdirSync(dirname(join(modules, dep)), { recursive: true });
        symlinkSync(join(ROOT, 'node_modules', dep), join(modules, dep), 'dir');
    }
    const mcp = JSON.parse(readFileSync(join(ROOT, 'dist-kernel-mcp/package.json'), 'utf8'));
    const command = join(modules, mcp.name, Object.values(mcp.bin)[0]);
    const sceneFile = join(project, 'scene.json');

    const child = spawn(process.execPath, [command, sceneFile], { cwd: project, stdio: ['pipe', 'pipe', 'inherit'] });
    const lines = createInterface({ input: child.stdout });
    const waiting = new Map();
    lines.on('line', (line) => {
        const message = JSON.parse(line);
        waiting.get(message.id)?.(message);
        waiting.delete(message.id);
    });
    let next = 1;
    const rpc = (method, params = {}) => new Promise((done, reject) => {
        const id = next++;
        const timer = setTimeout(() => reject(new Error(`no answer to ${method} in 60 s`)), 60_000);
        waiting.set(id, (m) => { clearTimeout(timer); done(m); });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    const call = async (name, args = {}) => {
        const m = await rpc('tools/call', { name, arguments: args });
        if (m.error || m.result.isError) fail(`${name}: ${JSON.stringify(m.error ?? m.result.content)}`);
        return m.result;
    };

    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } });
    if (init.result?.serverInfo?.version !== mcp.version) fail(`serverInfo.version is ${init.result?.serverInfo?.version}, not ${mcp.version}`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const tools = (await rpc('tools/list')).result.tools.map((t) => t.name);
    for (const name of ['make_box', 'offset', 'subtract', 'view', 'export_scene', 'save']) if (!tools.includes(name)) fail(`no tool ${name}`);

    await call('make_box', { corner: [0, 0, 0], size: [2, 2, 1] });
    await call('make_cylinder', { model: 'cutter', center: [1, 1, -1], radius: 0.4, height: 3 });
    await call('subtract', { model: 'main', other: 'cutter' });
    await call('delete_model', { model: 'cutter' });
    const volume = (await call('measure', { model: 'main' })).structuredContent.volume;
    if (Math.abs(volume - (4 - Math.PI * 0.16)) > 1e-4) fail(`volume ${volume}`);
    const view = await call('view', { size: 160 });
    if (view.content[0].type !== 'image' || view.content[0].mimeType !== 'image/png') fail('view sent no PNG');
    const step = await call('export_scene', { format: 'step' });
    if (!readFileSync(step.structuredContent.file, 'utf8').startsWith('ISO-10303-21;')) fail('the STEP file is not STEP');
    await call('save');
    const saved = JSON.parse(readFileSync(sceneFile, 'utf8'));
    if (saved.models?.length !== 1) fail(`saved ${saved.models?.length} models`);
    child.stdin.end();
    await new Promise((done) => child.on('exit', done));
    console.log(`kernel-mcp-smoke: ${mcp.name}@${mcp.version} served ${tools.length} tools; built, viewed, exported and saved a scene.`);

    // The library entry: a host that carries the messages itself, keeping
    // files in memory as a browser page does.
    writeFileSync(join(project, 'library.mjs'), `
import { deflateSync } from 'node:zlib';
import { loadKernel } from '@commonplace-technologies/kernel';
import { createServer, encodePng, Scene } from '${mcp.name}';
await loadKernel();
const files = new Map();
const scene = new Scene();
const server = createServer({
    scene, path: 'scene.json', editable: true,
    save: async () => { files.set('scene.json', JSON.stringify(scene.toFile())); },
    writeExport: async (asked, suffix, data) => { const name = asked ?? 'scene.' + suffix; files.set(name, data); return name; },
    encodePng: async (raster) => encodePng(raster, (raw) => new Uint8Array(deflateSync(raw))),
});
let id = 0;
const call = async (name, args = {}) => {
    const m = await server.handle({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } });
    if (m.error || m.result.isError) throw new Error(name + ': ' + JSON.stringify(m.error ?? m.result.content));
    return m.result;
};
await server.handle({ jsonrpc: '2.0', id: ++id, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } } });
const listed = await server.handle({ jsonrpc: '2.0', id: ++id, method: 'tools/list', params: {} });
await call('make_box', { corner: [0, 0, 0], size: [2, 2, 1] });
const view = await call('view', { size: 128 });
if (view.content[0].mimeType !== 'image/png') throw new Error('view sent no PNG');
await call('export_scene', { format: 'step' });
await call('save');
if (!String(files.get('scene.step')).startsWith('ISO-10303-21;')) throw new Error('no STEP export: ' + [...files.keys()]);
if (!files.has('scene.json')) throw new Error('nothing saved');
process.stdout.write(String(listed.result.tools.length));
`);
    const served = await new Promise((done, reject) => {
        const lib = spawn(process.execPath, [join(project, 'library.mjs')], { cwd: project, stdio: ['ignore', 'pipe', 'inherit'] });
        let out = '';
        lib.stdout.on('data', (d) => { out += d; });
        lib.on('exit', (code) => (code === 0 ? done(out) : reject(new Error(`kernel-mcp-smoke: the library entry failed (exit ${code})`))));
    });
    if (Number(served) !== tools.length) fail(`the library entry served ${served} tools, the command ${tools.length}`);
    console.log(`kernel-mcp-smoke: the library entry served the same ${served} tools from a host that keeps files in memory.`);
} finally {
    rmSync(project, { recursive: true, force: true });
}
