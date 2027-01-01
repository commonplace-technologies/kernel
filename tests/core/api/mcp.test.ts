/**
 * The MCP server package's public constants and its renderer, each
 * through the package entry, as a host that carries the messages itself
 * uses them.
 */
import { deflateSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel } from '@commonplace-technologies/kernel';
import {
    INSTRUCTIONS, MODEL_NAME, PROTOCOL_VERSIONS, SCENE_FORMAT, SCENE_FORMAT_VERSION, SERVER_NAME, SERVER_VERSION, Scene, VIEWS,
    createServer, encodePng, renderImage, type Session,
} from '../../../packages/kernel-mcp/src/index';
import kernelPackage from '../../../packages/kernel/package.json';

/** A session that keeps everything in memory. */
function memorySession(): Session {
    return {
        scene: new Scene(),
        path: 'scene.json',
        editable: true,
        save: async () => {},
        writeExport: async (asked, suffix) => asked ?? `export${suffix}`,
        encodePng: async (raster) => encodePng(raster, (raw) => deflateSync(raw)),
    };
}

async function box(): Promise<Model> {
    const model = new Model();
    const r = await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [1, 0, 0], [1, 2, 0], [0, 2, 0]] }, height: 1 });
    expect(r.ok).toBe(true);
    return model;
}

beforeAll(async () => { await loadKernel(); });

describe('the handshake', () => {
    const initialize = async (protocolVersion: string) => {
        const server = createServer(memorySession());
        const r = await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'test', version: '0' } } });
        return (r as { result: { protocolVersion: string; serverInfo: { name: string; version: string }; instructions: string } }).result;
    };

    it('names the server SERVER_NAME at SERVER_VERSION, the kernel release, and gives INSTRUCTIONS', async () => {
        const result = await initialize(PROTOCOL_VERSIONS[0]);
        expect(result.serverInfo.name).toBe(SERVER_NAME);
        expect(result.serverInfo.version).toBe(SERVER_VERSION);
        expect(SERVER_VERSION).toBe(kernelPackage.version);
        expect(result.instructions).toBe(INSTRUCTIONS);
        expect(INSTRUCTIONS.length).toBeGreaterThan(200);
    });

    it('answers in each of PROTOCOL_VERSIONS when asked, and in the newest otherwise', async () => {
        expect([...PROTOCOL_VERSIONS]).toEqual([...PROTOCOL_VERSIONS].sort().reverse());
        for (const v of PROTOCOL_VERSIONS) expect((await initialize(v)).protocolVersion).toBe(v);
        expect((await initialize('1999-01-01')).protocolVersion).toBe(PROTOCOL_VERSIONS[0]);
    });
});

describe('MODEL_NAME', () => {
    it('admits letters, digits, spaces, _ . - up to 64, starting with a letter or digit', () => {
        for (const ok of ['main', 'Wall 2', 'a.b_c-d', '9', 'x'.repeat(64)]) expect(MODEL_NAME.test(ok), ok).toBe(true);
        for (const bad of ['', ' lead', '-x', 'x'.repeat(65), 'a/b', 'é']) expect(MODEL_NAME.test(bad), bad).toBe(false);
    });

    it('is the rule a scene holds names to', () => {
        const scene = new Scene();
        expect(() => scene.ensure('a/b')).toThrow(/not a usable model name/);
        expect(scene.ensure('Wall 2').name).toBe('Wall 2');
    });
});

describe('SCENE_FORMAT and SCENE_FORMAT_VERSION', () => {
    it('are what a scene saves, and a later version is refused', async () => {
        const scene = new Scene();
        scene.adopt('main', await box());
        const file = scene.toFile();
        expect(file.format).toBe(SCENE_FORMAT);
        expect(file.version).toBe(SCENE_FORMAT_VERSION);
        expect(Scene.fromFile(JSON.parse(JSON.stringify(file))).list().map((m) => m.name)).toEqual(['main']);
        expect(() => Scene.fromFile({ ...file, version: SCENE_FORMAT_VERSION + 1 })).toThrow(/newer/);
    });
});

describe('renderImage and VIEWS', () => {
    it('draws a box from each named view, size × size, with pixels that are not background', async () => {
        const model = await box();
        const pictures = new Map<string, string>();
        for (const [name, direction] of Object.entries(VIEWS)) {
            const r = renderImage([{ name: 'main', model }], { direction, size: 64 });
            expect(r, name).not.toBeNull();
            expect(r!.width).toBe(64);
            expect(r!.height).toBe(64);
            expect(r!.rgb.length).toBe(64 * 64 * 3);
            const corner = r!.rgb.slice(0, 3).join();
            let drawn = 0;
            for (let i = 0; i < r!.rgb.length; i += 3) if (r!.rgb.slice(i, i + 3).join() !== corner) drawn++;
            expect(drawn, name).toBeGreaterThan(64);
            pictures.set(name, Buffer.from(r!.rgb).toString('base64'));
        }
        // A box seen from opposite sides can look the same; from above and from the corner it cannot.
        expect(pictures.get('iso')).not.toBe(pictures.get('top'));
    });

    it('returns null when there is nothing to draw', () => {
        expect(renderImage([], { direction: VIEWS.iso, size: 32 })).toBeNull();
        expect(renderImage([{ name: 'main', model: new Model() }], { direction: VIEWS.iso, size: 32 })).toBeNull();
    });
});
