// Two promises the server makes an agent: every edit can be asked first
// (`dryRun`) and then changes nothing, and a call canceled while it waits
// is never run.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '@commonplace-technologies/kernel';
import { callQueue } from './callQueue';
import { createServer, Scene, type McpServer } from './index';
import type { Session } from './tools';

function serverOn(scene: Scene): McpServer {
    return createServer({ scene, path: join(tmpdir(), 'kernel-mcp-dry'), editable: true, save: async () => {}, writeExport: async () => '', encodePng: async () => new Uint8Array() } as Session);
}

const request = (id: number, name: string, args: Record<string, unknown> = {}) =>
    ({ jsonrpc: '2.0' as const, id, method: 'tools/call', params: { name, arguments: args } });

/**
 * Everything about a scene an edit could change: its file (models and
 * units) and its history. Each save stamps a model with a fresh `version`,
 * so the stamp is left out.
 */
const stateOf = (scene: Scene) => JSON.stringify(
    { file: scene.toFile(), history: scene.history(), redo: scene.canRedo() },
    (key, value) => (key === 'version' && typeof value === 'string' ? undefined : value),
);

beforeAll(async () => {
    await loadKernel();
}, 60_000);

describe('dryRun', () => {
    it('is a field of every edit', async () => {
        const tools = ((await serverOn(new Scene()).handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as any).result.tools as
            { name: string; inputSchema: { properties: Record<string, unknown> }; annotations: { readOnlyHint: boolean } }[];
        // `save` writes the file and changes no model: it is not an edit.
        const edits = tools.filter((t) => !t.annotations.readOnlyHint && t.name !== 'save');
        expect(edits.length).toBeGreaterThan(20);
        expect(edits.filter((t) => !('dryRun' in t.inputSchema.properties)).map((t) => t.name)).toEqual([]);
    });

    it('changes nothing on transform_model, delete_model, set_units, undo and redo', async () => {
        const scene = new Scene();
        const server = serverOn(scene);
        let id = 1;
        const call = async (name: string, args: Record<string, unknown> = {}) => ((await server.handle(request(id++, name, args))) as any).result;
        expect((await call('make_box', { corner: [0, 0, 0], size: [1, 1, 1] })).isError).toBeFalsy();
        expect((await call('make_box', { model: 'other', corner: [3, 0, 0], size: [1, 1, 1] })).isError).toBeFalsy();
        expect((await call('undo')).isError).toBeFalsy();
        const before = stateOf(scene);
        const asks: [string, Record<string, unknown>][] = [
            ['transform_model', { translate: [10, 0, 0] }],
            ['transform_model', { translate: [10, 0, 0], copyTo: 'copy' }],
            ['delete_model', { model: 'main' }],
            ['set_units', { units: 'mm' }],
            ['undo', {}],
            ['redo', {}],
        ];
        for (const [name, args] of asks) {
            const r = await call(name, { ...args, dryRun: true });
            expect(r.isError, name).toBeFalsy();
            expect(r.structuredContent.wouldRun, name).toBe(true);
            expect(stateOf(scene), name).toBe(before);
        }
        // A dry run is refused where the edit would be.
        expect((await call('delete_model', { model: 'nowhere', dryRun: true })).structuredContent.code).toBe('unknown-model');
        expect((await call('undo', { dryRun: true })).isError).toBeFalsy();
        expect((await call('undo')).isError).toBeFalsy();
        expect((await call('undo', { dryRun: true })).structuredContent.code).toBe('nothing-to-undo');
    });

    it('refuses a field a tool does not know, so a misspelled dryRun makes nothing', async () => {
        const scene = new Scene();
        const server = serverOn(scene);
        const r = ((await server.handle(request(1, 'make_box', { corner: [0, 0, 0], size: [1, 1, 1], dryrun: true }))) as any).result;
        expect(r.isError).toBe(true);
        expect(r.structuredContent.code).toBe('invalid-operands');
        expect(r.structuredContent.message).toMatch(/dryrun/);
        expect(scene.list()).toEqual([]);
    });
});

describe('notifications/cancelled', () => {
    /** Send every line at once, as a client that sends calls together, and collect the answers. */
    async function send(server: McpServer, messages: readonly unknown[]): Promise<any[]> {
        const answers: any[] = [];
        const queue = callQueue(async (line) => {
            const response = await server.handleLine(line);
            if (response) answers.push(response);
        });
        for (const m of messages) queue.take(JSON.stringify(m));
        await queue.idle();
        return answers;
    }

    it('drops a call that has not started, and answers the others in order', async () => {
        const scene = new Scene();
        const answers = await send(serverOn(scene), [
            request(1, 'make_box', { corner: [0, 0, 0], size: [1, 1, 1] }),
            request(2, 'make_box', { corner: [5, 0, 0], size: [1, 1, 1] }),
            { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2, reason: 'stop' } },
            request(3, 'scene_summary'),
        ]);
        expect(answers.map((a) => a.id)).toEqual([1, 3]);
        expect(answers[1].result.structuredContent.models[0].faceCount).toBe(6);
    });

    it('changes nothing when it names a call that is done, was never sent, or has another id type', async () => {
        const scene = new Scene();
        const answers = await send(serverOn(scene), [
            request(1, 'make_box', { corner: [0, 0, 0], size: [1, 1, 1] }),
            request(2, 'make_box', { model: 'b', corner: [5, 0, 0], size: [1, 1, 1] }),
            { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: '2' } },
            { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 99 } },
            { jsonrpc: '2.0', method: 'notifications/cancelled', params: {} },
        ]);
        expect(answers.map((a) => a.id)).toEqual([1, 2]);
        expect(scene.list().map((m) => m.name)).toEqual(['main', 'b']);
        // Canceling a call already answered does nothing to the scene.
        const later = await send(serverOn(scene), [{ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }]);
        expect(later).toEqual([]);
        expect(scene.list()).toHaveLength(2);
    });

    it('answers a line that is not JSON, in its place', async () => {
        const server = serverOn(new Scene());
        const answers: any[] = [];
        const queue = callQueue(async (line) => {
            const response = await server.handleLine(line);
            if (response) answers.push(response);
        });
        queue.take('{not json');
        queue.take(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }));
        await queue.idle();
        expect(answers.map((a) => a.error?.code ?? a.id)).toEqual([-32700, 7]);
    });
});
