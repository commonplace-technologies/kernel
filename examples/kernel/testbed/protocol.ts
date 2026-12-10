/**
 * The messages between the page (`main.ts`) and the run worker
 * (`run.worker.ts`). Every message about a run carries its `runId`, so the
 * page drops what a stopped run's worker sends late.
 */
import type { InspectRequest, Inspection } from './inspect';
import type { Download, FlatDrawing, OpenedFile, TraceEntry } from './run';

/** How an edge is inked. */
export const EDGE_KINDS = ['hard', 'soft', 'valley', 'mountain'] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];

/**
 * One shown mesh, drawn: its faces' triangles merged into one buffer, its
 * edges as polylines, its corners, each with the kernel's id so the page
 * can hover and highlight without asking the worker.
 */
export interface MeshDrawing {
    label: string;
    /** `describe()`'s one line. */
    summary: string;
    /** `x, y, z` per vertex, three vertices per triangle, face after face. */
    positions: Float32Array;
    normals: Float32Array;
    /** Face `i` owns vertices `faceStarts[i]` up to `faceStarts[i + 1]` (one more entry than faces). */
    faceIds: string[];
    faceStarts: Uint32Array;
    /** Edge `i` is the polyline of points `edgeStarts[i]` up to `edgeStarts[i + 1]` in `edgePoints`, inked as `EDGE_KINDS[edgeKinds[i]]`. */
    edgeIds: string[];
    edgeKinds: Uint8Array;
    edgeStarts: Uint32Array;
    /** `x, y, z` per point. */
    edgePoints: Float32Array;
    vertexIds: string[];
    /** `x, y, z` per vertex in `vertexIds`. */
    vertexPositions: Float32Array;
}

export type PageMessage =
    | { type: 'run'; runId: number; source: string; file: OpenedFile | null }
    | { type: 'inspect'; queryId: number; request: InspectRequest };

export type WorkerMessage =
    | { type: 'ready' }
    | { type: 'print'; runId: number; line: string }
    | { type: 'trace'; runId: number; entry: TraceEntry }
    | { type: 'done'; runId: number; ms: number; meshes: MeshDrawing[]; flats: FlatDrawing[]; downloads: Download[]; error?: string; errorLine?: number }
    | { type: 'inspection'; queryId: number; inspection: Inspection | null };
