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
import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { loadKernel, setMeshPostconditionGate } from '@commonplace-technologies/kernel';
import { Model } from './model';
import { createServer } from './server';
import type { Session } from './tools';

const USAGE = 'usage: commonplace-kernel-mcp <model.json> [--read-only]';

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
    };
}

export async function main(argv: readonly string[]): Promise<void> {
    const flags = argv.filter((a) => a.startsWith('--'));
    const files = argv.filter((a) => !a.startsWith('--'));
    if (files.length !== 1 || flags.some((f) => f !== '--read-only')) {
        process.stderr.write(`${USAGE}\n`);
        process.exit(2);
    }
    await loadKernel();
    // Every verb commits a mesh the validator accepts, or is refused.
    setMeshPostconditionGate(true);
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
