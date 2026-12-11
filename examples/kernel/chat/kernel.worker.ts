/**
 * The kernel worker: the kernel's MCP server (`src/kernel-mcp`) running in
 * the browser, over one model held here. The page sends it the JSON-RPC
 * messages an MCP client would send (initialize, tools/list, tools/call)
 * and draws the model it sends back after each edit. No server is
 * involved: the tools run on this machine, in this worker.
 */
import { loadKernel, setMeshPostconditionGate } from '@commonplace-technologies/kernel';
import { Model } from '../../../src/kernel-mcp/model';
import type { McpServer } from '../../../src/kernel-mcp/protocol';
import { createServer } from '../../../src/kernel-mcp/server';
import type { Session } from '../../../src/kernel-mcp/tools';
import { drawing } from '../testbed/drawing';
import type { MeshDrawing } from '../testbed/protocol';
import type { OutputFile, PageMessage, WorkerMessage } from './protocol';

const post = (message: WorkerMessage, transfer: Transferable[] = []): void => postMessage(message, { transfer });

const MODEL_FILE = 'model.json';

const MIME: Record<string, string> = {
    json: 'application/json', step: 'model/step', stp: 'model/step', stl: 'model/stl', obj: 'model/obj',
    pdf: 'application/pdf', svg: 'image/svg+xml',
};

function offer(name: string, data: string | Uint8Array): void {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    const file: OutputFile = { name, mimeType: MIME[name.replace(/^.*\./, '').toLowerCase()] ?? 'application/octet-stream', bytes };
    post({ type: 'file', file }, [bytes.buffer as ArrayBuffer]);
}

/** A PNG through the browser's own encoder (an `OffscreenCanvas`), so no zlib ships here. */
async function browserPng({ rgb, width, height }: { rgb: Uint8Array; width: number; height: number }): Promise<Uint8Array> {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot draw a picture in a worker.');
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
        rgba[j] = rgb[i]; rgba[j + 1] = rgb[i + 1]; rgba[j + 2] = rgb[i + 2]; rgba[j + 3] = 255;
    }
    context.putImageData(new ImageData(rgba, width, height), 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return new Uint8Array(await blob.arrayBuffer());
}

function session(model: Model): Session {
    return {
        model,
        path: MODEL_FILE,
        editable: true,
        save: async () => {
            offer(MODEL_FILE, JSON.stringify(model.toFile()));
            model.dirty = false;
        },
        writeExport: async (asked, suffix, data) => {
            // Only a name: there is no folder here, the file goes to the person as a download.
            const name = (asked ?? `${MODEL_FILE.replace(/\.json$/, '')}.${suffix}`).replace(/^.*[\\/]/, '').replace(/[^\w .-]/g, '_') || `model.${suffix}`;
            if (name === MODEL_FILE) throw new Error('An export cannot replace the model file itself.');
            offer(name, data);
            return `${name} (offered to the person as a download)`;
        },
        encodePng: browserPng,
    };
}

let model = new Model();
let server: McpServer = createServer(session(model));
/** Tools that only read: after them the scene is the same. */
let readOnly = new Set<string>();

async function listReadOnly(): Promise<void> {
    const listed = await server.handle({ jsonrpc: '2.0', id: 0, method: 'tools/list' });
    const tools = (listed?.result as { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }).tools;
    readOnly = new Set(tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name));
}

function sendScene(): void {
    const meshes: MeshDrawing[] = [];
    for (const body of model.list()) {
        if (body.mesh.faces.size + body.mesh.halfEdges.size === 0) continue;
        try { meshes.push(drawing(body.mesh, body.name)); } catch { /* a body that cannot be drawn is left out */ }
    }
    const bodies = model.list().length;
    const summary = bodies === 0 ? 'Empty model' : `${bodies} ${bodies === 1 ? 'body' : 'bodies'}, units ${model.units}`;
    post({ type: 'scene', meshes, summary }, meshes.flatMap((m) => [
        m.positions.buffer, m.normals.buffer, m.faceStarts.buffer, m.edgeKinds.buffer, m.edgeStarts.buffer, m.edgePoints.buffer, m.vertexPositions.buffer,
    ] as ArrayBuffer[]));
}

function replace(next: Model): void {
    model = next;
    server = createServer(session(model));
    sendScene();
}

// One message at a time, in order: an edit must see the edit before it.
let queue: Promise<void> = Promise.resolve();
const ready = loadKernel().then(async () => {
    // Every edit commits a model the validator accepts, or is refused.
    setMeshPostconditionGate(true);
    await listReadOnly();
});

onmessage = (event: MessageEvent<PageMessage>) => {
    const message = event.data;
    queue = queue.then(() => ready).then(async () => {
        if (message.type === 'reset') { replace(new Model()); return; }
        if (message.type === 'open') {
            try { replace(Model.fromFile(JSON.parse(message.text) as unknown)); post({ type: 'opened' }); }
            catch (e) { post({ type: 'opened', error: e instanceof Error ? e.message : String(e) }); }
            return;
        }
        const response = await server.handle(message.message);
        post({ type: 'rpc', id: message.id, response });
        const m = message.message as { method?: string; params?: { name?: string } };
        if (m.method === 'tools/call' && !readOnly.has(String(m.params?.name))) sendScene();
    }).catch((e: unknown) => {
        if (message.type === 'rpc') post({ type: 'rpc', id: message.id, response: { jsonrpc: '2.0', id: null, error: { code: -32603, message: String(e) } } });
    });
};

void ready.then(() => post({ type: 'ready' }), () => post({ type: 'ready' }));
