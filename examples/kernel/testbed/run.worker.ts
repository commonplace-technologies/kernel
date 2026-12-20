/**
 * The run worker: it owns the kernel and every mesh a script makes; the
 * page owns only pixels and text. The page makes a fresh worker for each
 * run and terminates it to stop one, so a script that never returns
 * cannot hang the page, and kernel state never carries from run to run.
 * After the run it stays to answer the Inspector about what it showed.
 */
import { loadKernel, type HalfEdgeMesh, type Model } from '@commonplace-technologies/kernel';
import { drawing } from './drawing';
import { inspect } from './inspect';
import type { MeshDrawing, PageMessage, WorkerMessage } from './protocol';
import { runScript, type OpenedFile } from './run';

const post = (message: WorkerMessage, transfer: Transferable[] = []): void => postMessage(message, { transfer });

let busy = false;
let shown: (Model | HalfEdgeMesh)[] = [];
let labels: string[] = [];

async function run(runId: number, source: string, file: OpenedFile | null): Promise<void> {
    busy = true;
    const started = performance.now();
    const outcome = await runScript(source, {
        print: (line) => post({ type: 'print', runId, line }),
        trace: (entry) => post({ type: 'trace', runId, entry }),
    }, file);
    shown = outcome.shown;
    labels = outcome.labels;
    const meshes: MeshDrawing[] = [];
    let error = outcome.error;
    try {
        outcome.shown.forEach((mesh, i) => meshes.push(drawing(mesh, outcome.labels[i], outcome.matrices[i])));
    } catch (e) {
        error ??= `Drawing the result failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    const transfer = meshes.flatMap((m) => [
        m.positions.buffer, m.normals.buffer, m.faceStarts.buffer, m.edgeKinds.buffer, m.edgeStarts.buffer, m.edgePoints.buffer, m.vertexPositions.buffer,
    ]).concat(outcome.downloads.map((d) => d.bytes.buffer));
    post({
        type: 'done', runId, ms: performance.now() - started, meshes, flats: outcome.flats, downloads: outcome.downloads,
        ...(error !== undefined ? { error } : {}),
        ...(outcome.errorLine !== undefined && error === outcome.error ? { errorLine: outcome.errorLine } : {}),
    }, transfer);
}

onmessage = (event: MessageEvent<PageMessage>) => {
    const message = event.data;
    if (message.type === 'run') {
        if (!busy) void run(message.runId, message.source, message.file);
        return;
    }
    let inspection = null;
    try { inspection = inspect(shown, labels, message.request); } catch { /* a read that throws answers nothing */ }
    // Records are plain data, but a query may hand back typed arrays or class instances: send a JSON copy.
    post({ type: 'inspection', queryId: message.queryId, inspection: inspection && JSON.parse(JSON.stringify(inspection)) });
};

// Warm: a spare worker has the kernel loaded before it is handed a run.
void loadKernel().then(() => post({ type: 'ready' }), () => post({ type: 'ready' }));
