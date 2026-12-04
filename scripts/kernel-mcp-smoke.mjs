#!/usr/bin/env node
// The MCP server package run the way an MCP host runs it:
//
//   npm run build:kernel && node scripts/kernel-mcp-smoke.mjs
//
// Makes an empty project in a temp directory whose node_modules holds the
// three built packages and the packages their manifests name, and nothing
// else of this repo. Then starts the package's command on a new model file,
// speaks MCP to it over stdio (initialize, list the tools, build a box with a
// hole, look at it, export STEP, save) and checks each answer and file.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DISTS = ['dist-kernel', 'dist-kernel-step', 'dist-kernel-mcp'];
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
    const model = join(project, 'model.json');

    const child = spawn(process.execPath, [command, model], { cwd: project, stdio: ['pipe', 'pipe', 'inherit'] });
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
    for (const name of ['make_box', 'offset', 'combine', 'view', 'export_model', 'save']) if (!tools.includes(name)) fail(`no tool ${name}`);

    await call('make_box', { corner: [0, 0, 0], size: [2, 2, 1] });
    await call('make_cylinder', { body: 'cutter', center: [1, 1, -1], radius: 0.4, height: 3 });
    const cut = await call('combine', { op: 'subtract', body: 'main', other: 'cutter' });
    const volume = cut.structuredContent.body.volume;
    if (Math.abs(volume - (4 - Math.PI * 0.16)) > 1e-4) fail(`volume ${volume}`);
    const view = await call('view', { size: 160 });
    if (view.content[0].type !== 'image' || view.content[0].mimeType !== 'image/png') fail('view sent no PNG');
    const step = await call('export_model', { format: 'step' });
    if (!readFileSync(step.structuredContent.file, 'utf8').startsWith('ISO-10303-21;')) fail('the STEP file is not STEP');
    await call('save');
    const saved = JSON.parse(readFileSync(model, 'utf8'));
    if (saved.bodies?.length !== 1) fail(`saved ${saved.bodies?.length} bodies`);
    child.stdin.end();
    await new Promise((done) => child.on('exit', done));
    console.log(`kernel-mcp-smoke: ${mcp.name}@${mcp.version} served ${tools.length} tools; built, viewed, exported and saved a model.`);
} finally {
    rmSync(project, { recursive: true, force: true });
}
