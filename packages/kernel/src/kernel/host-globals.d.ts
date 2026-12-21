// What the kernel needs from its host beyond ES2022 (plan 132 W4): the
// kernel type-checks with `lib: ["ES2022"]` and no DOM, so every global it
// touches is declared here, and only the parts it calls. Every host the
// package targets (a browser page or worker, Node 18+, Deno, Bun) has these.
// The packages' own type checks alone read this file (packages/<name>/tsconfig.json);
// the app has the DOM library, so config/tsconfig.app.json excludes it.
//
// Optional host features are read through `globalThis` and tested before use;
// the Web Worker lane of the exact Boolean (`bsp/ExactBooleanWorkerBridge.ts`,
// `bsp/exact-boolean.worker.ts`) runs only where `Worker` exists.

interface Console {
    log(...data: unknown[]): void;
    info(...data: unknown[]): void;
    warn(...data: unknown[]): void;
    error(...data: unknown[]): void;
    debug(...data: unknown[]): void;
    trace(...data: unknown[]): void;
    group(...data: unknown[]): void;
    groupCollapsed(...data: unknown[]): void;
    groupEnd(): void;
    table(data: unknown): void;
    time(label?: string): void;
    timeEnd(label?: string): void;
}
declare var console: Console;

interface Performance {
    now(): number;
}
declare var performance: Performance;

declare function setTimeout(handler: (...args: unknown[]) => void, timeout?: number): number;
declare function clearTimeout(id: number | undefined): void;

interface TextEncoder {
    encode(input?: string): Uint8Array;
}
declare var TextEncoder: { new (): TextEncoder };
interface TextDecoder {
    decode(input?: ArrayBufferView | ArrayBuffer): string;
}
declare var TextDecoder: { new (label?: string): TextDecoder };

interface Crypto {
    getRandomValues<T extends ArrayBufferView>(array: T): T;
}
declare var crypto: Crypto;

interface URL {
    readonly href: string;
}
declare var URL: { new (url: string, base?: string | URL): URL };
interface ImportMeta {
    readonly url: string;
}

// The exact Boolean's worker lane (browser hosts).
type Transferable = ArrayBuffer;
interface MessageEvent<T = unknown> {
    readonly data: T;
}
interface Worker {
    postMessage(message: unknown, transfer?: Transferable[]): void;
    onmessage: ((ev: MessageEvent) => void) | null;
    onerror: ((ev: unknown) => void) | null;
    terminate(): void;
}
declare var Worker: { new (url: string | URL, options?: { type?: 'classic' | 'module' }): Worker };
declare var self: {
    postMessage(message: unknown, transfer?: Transferable[]): void;
    onmessage: ((ev: MessageEvent) => void) | null;
};
