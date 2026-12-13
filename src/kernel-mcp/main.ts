/**
 * The kernel's MCP server over stdio, for an MCP host on this machine
 * (Claude Code, Claude Desktop, any host that starts a server as a process):
 *
 *     commonplace-kernel-mcp model.json              # build and edit; save writes the file
 *     commonplace-kernel-mcp model.json --read-only  # read, look and export only
 *
 * A file that does not exist yet opens as an empty model, made on the
 * first save. Messages are newline-delimited JSON-RPC on stdin and stdout,
 * as the MCP stdio transport says; anything else goes to stderr.
 */
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { deflateSync } from 'node:zlib';
import { loadKernel } from '@commonplace-technologies/kernel';
import { Model } from './model';
import { encodePng } from './render';
import { createServer } from './server';
import type { Session } from './tools';

const USAGE = 'usage: commonplace-kernel-mcp <model.json> [--read-only]';

/** A path for an export: inside the model's folder, never outside it. */
function outputPath(modelPath: string, asked: string | undefined, suffix: string): string {
    const folder = dirname(modelPath);
    const base = modelPath.replace(/\.json$/i, '');
    const path = asked ? resolve(folder, asked) : `${base}.${suffix}`;
    const inside = (root: string, p: string) => {
        const rel = relative(root, p);
        return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
    };
    if (!inside(folder, path)) throw new Error(`Exports go in the model's folder (${folder}); ${path} is outside it.`);
    if (path === modelPath || path === `${modelPath}.saving`) throw new Error('An export cannot replace the model file itself.');
    // Follow links: the folder an export lands in, once resolved on disk, must still be inside the model's folder.
    const realFolder = realpathSync(folder);
    let existing = dirname(path);
    while (!existsSync(existing)) existing = dirname(existing);
    const realParent = realpathSync(existing);
    if (realParent !== realFolder && !inside(realFolder, realParent)) throw new Error(`${path} leads outside the model's folder through a link.`);
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error(`${path} is a link; exports do not write through links.`);
    mkdirSync(dirname(path), { recursive: true });
    return path;
}

export async function openSession(file: string, editable: boolean): Promise<Session> {
    const path = resolve(file);
    const model = existsSync(path) ? Model.fromFile(JSON.parse(await readFile(path, 'utf-8')) as unknown) : new Model();
    return {
        model,
        path,
        editable,
        save: async () => {
            // Write beside the file and rename over it, so a failed write never leaves half a model.
            const temporary = `${path}.saving`;
            await writeFile(temporary, JSON.stringify(model.toFile()), 'utf-8');
            await rename(temporary, path);
            model.dirty = false;
        },
        writeExport: async (asked, suffix, data) => {
            const file = outputPath(path, asked, suffix);
            await writeFile(file, data);
            return file;
        },
        encodePng: async (raster) => encodePng(raster, (raw) => new Uint8Array(deflateSync(raw))),
    };
}

export async function main(argv: readonly string[]): Promise<void> {
    const flags = argv.filter((a) => a.startsWith('--'));
    const files = argv.filter((a) => !a.startsWith('--'));
    if (files.length !== 1 || flags.some((f) => f !== '--read-only')) {
        process.stderr.write(`${USAGE}\n`);
        process.exit(2);
    }
    // Every verb checks the model after its step and is refused rather
    // than commit a model the validator rejects (on by default).
    await loadKernel();
    const session = await openSession(files[0], !flags.includes('--read-only'));
    const server = createServer(session);
    process.stderr.write(`commonplace-kernel-mcp: ${existsSync(session.path) ? 'opened' : 'new model'} ${session.path}${session.editable ? '' : ' (read-only)'}\n`);

    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    // One at a time, in order: an edit must see the edit before it.
    let queue: Promise<void> = Promise.resolve();
    lines.on('line', (line) => {
        if (line.trim() === '') return;
        queue = queue.then(async () => {
            const response = await server.handleLine(line);
            if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
        });
    });
    lines.on('close', () => {
        void queue.then(() => {
            if (session.model.dirty) process.stderr.write('commonplace-kernel-mcp: closed with unsaved edits; the file is unchanged.\n');
        });
    });
}
