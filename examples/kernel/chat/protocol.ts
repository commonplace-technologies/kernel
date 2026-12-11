/**
 * The messages between the chat page (`main.ts`) and the kernel worker
 * (`kernel.worker.ts`). The worker holds the model and the kernel's MCP
 * server; the page holds the conversation and the pixels.
 */
import type { MeshDrawing } from '../testbed/protocol';

/** A file a tool made (an export, or the model saved): the page offers it as a download. */
export interface OutputFile {
    name: string;
    mimeType: string;
    bytes: Uint8Array;
}

export type PageMessage =
    /** One JSON-RPC 2.0 request for the MCP server, answered by `rpc` with the same `id`. */
    | { type: 'rpc'; id: number; message: unknown }
    /** Start again with an empty model. */
    | { type: 'reset' }
    /** Open a model file (the JSON `save` writes). */
    | { type: 'open'; text: string };

export type WorkerMessage =
    | { type: 'ready' }
    | { type: 'rpc'; id: number; response: unknown }
    /** The model as drawn, after anything that may have changed it. */
    | { type: 'scene'; meshes: MeshDrawing[]; summary: string }
    | { type: 'file'; file: OutputFile }
    | { type: 'opened'; error?: string };
