/**
 * ADR-118 — the exact Boolean in a Web Worker: the job handler
 * (`ExactBooleanWorkerHandler.ts`) wired to this worker's `onmessage`. The
 * main-thread side is `ExactBooleanWorkerBridge.ts`.
 * @internal
 */
import { handleExactBooleanMessage, type ExactBooleanWorkerIn } from './ExactBooleanWorkerHandler';

export type { ExactBooleanWorkerIn, ExactBooleanWorkerOut } from './ExactBooleanWorkerHandler';
export { handleExactBooleanMessage, loadExactBooleanSolvers } from './ExactBooleanWorkerHandler';

if (typeof self !== 'undefined' && typeof (self as { postMessage?: unknown }).postMessage === 'function'
    && typeof (globalThis as { document?: unknown }).document === 'undefined') {
    self.onmessage = (e: MessageEvent) => {
        void handleExactBooleanMessage(e.data as ExactBooleanWorkerIn).then((out) => {
            const transfer = 'bytes' in out ? [out.bytes] : [];
            (self as unknown as Worker).postMessage(out, transfer);
        });
    };
}
