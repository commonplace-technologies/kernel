/**
 * Runs a testbed script: the body of an async function with the two
 * packages and two helpers in scope. No DOM here: the page runs it in a
 * worker (`run.worker.ts`), and the examples are tested in Node
 * (`src/core/integration/kernel-testbed.test.ts`) through the same
 * function.
 */
import * as kernel from '@commonplace-technologies/kernel';
import * as ifc from '@commonplace-technologies/kernel-ifc';
import * as step from '@commonplace-technologies/kernel-step';
import { flatSVG } from './flat';

/** One verb call the script made, as the Output panel lists it. */
export interface TraceEntry {
    /** The verb's name as `canRun` takes it: `offset`, `draw.cuboid`. */
    verb: string;
    /** `committed`, `refused`, or `preview` for a `{ dryRun: true }` call. */
    outcome: 'committed' | 'refused' | 'preview';
    /** The refusal's code and message, when it refused. */
    code?: string;
    message?: string;
    /** Wall-clock time of the call. */
    ms: number;
    /** Faces the call made and removed (a preview: would make and remove). */
    facesCreated: number;
    facesRemoved: number;
}

/** What a run reports as it goes; the worker forwards each to the page. */
export interface RunSink {
    print?(line: string): void;
    trace?(entry: TraceEntry): void;
    show?(model: kernel.Model | kernel.HalfEdgeMesh, label: string): void;
}

/** A file the page opened for the script (`file`): its name and bytes. */
export interface OpenedFile {
    name: string;
    bytes: Uint8Array;
}

/** A flat drawing `showFlat()` made: an SVG string. */
export interface FlatDrawing {
    label: string;
    svg: string;
}

/** A file `download()` offered: its name, media type and bytes. */
export interface Download {
    name: string;
    type: string;
    bytes: Uint8Array;
}

export interface RunOutcome {
    /** What the script printed, a line each. */
    lines: string[];
    /** Every verb call, in order. */
    trace: TraceEntry[];
    /** The meshes it showed, in order, their labels, and where each stands (a column-major 4×4, or none). */
    shown: (kernel.Model | kernel.HalfEdgeMesh)[];
    labels: string[];
    matrices: (number[] | undefined)[];
    /** What it drew flat, in order. */
    flats: FlatDrawing[];
    /** The files it offered. */
    downloads: Download[];
    /** The message of what it threw, when it threw. */
    error?: string;
    /** The script line (1-based) it threw from, when the engine says. */
    errorLine?: number;
}

const text = (value: unknown): string => {
    if (typeof value === 'string') return value;
    try { return JSON.stringify(value); } catch { return String(value); }
};

type ScriptFunction = (...args: unknown[]) => Promise<unknown>;
const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (...args: string[]) => ScriptFunction;

/** The name a script's stack frames carry, so a thrown line can be found in any engine. */
const SCRIPT_URL = 'testbed-script.js';
const PARAMS = ['kernel', 'step', 'ifc', 'show', 'print', 'showFlat', 'download', 'file'] as const;
const compile = (source: string): ScriptFunction => new AsyncFunction(...PARAMS, `${source}\n//# sourceURL=${SCRIPT_URL}`);

/** The script's line from a stack, or undefined. */
const stackLine = (stack: string | undefined): number | undefined => {
    const match = stack?.match(new RegExp(`${SCRIPT_URL.replace('.', '\\.')}:(\\d+)`));
    return match ? Number(match[1]) : undefined;
};

/**
 * How many lines the engine puts before a script's first line (the
 * function's header). Measured once, since engines differ.
 */
let headerLines: number | undefined;
async function lineOffset(): Promise<number> {
    if (headerLines === undefined) {
        try { await compile('throw new Error();')(); } catch (error) {
            headerLines = (stackLine((error as Error).stack) ?? 1) - 1;
        }
    }
    return headerLines ?? 0;
}

/**
 * The public verbs the trace wraps: every name `canRun` takes, and
 * `transformEntities`. `draw.*` names are the members of `kernel.draw`.
 */
export const TRACED_VERBS = [
    'draw.line', 'draw.rectangle', 'draw.points', 'draw.circle', 'draw.ellipse', 'draw.arc', 'draw.arcTwoPoint',
    'draw.arcCenterRadius', 'draw.curve', 'draw.cuboid', 'loft', 'revolve', 'skin', 'sweep', 'imprint', 'merge', 'unite',
    'subtract', 'intersect', 'move', 'offset', 'develop', 'regrain', 'markCrease', 'fold', 'layOutNet', 'foldUpNet',
    'fillet', 'patch', 'transformEntities',
] as const;

interface ResultLike {
    ok?: boolean;
    error?: { code?: string; message?: string };
    created?: { faces?: readonly string[] };
    removed?: { faces?: readonly string[] };
}

type AnyVerb = (...args: unknown[]) => Promise<unknown>;

/** `verb`, reporting each call to `record`. */
function traced(name: string, verb: AnyVerb, record: (entry: TraceEntry) => void): AnyVerb {
    return async (...args: unknown[]) => {
        const preview = (args[2] as { dryRun?: boolean } | undefined)?.dryRun === true;
        const started = performance.now();
        const result = await verb(...args);
        const r = (result ?? {}) as ResultLike;
        record({
            verb: name,
            outcome: r.ok === false ? 'refused' : preview ? 'preview' : 'committed',
            ...(r.ok === false ? { code: r.error?.code ?? 'unknown', message: r.error?.message ?? '' } : {}),
            ms: performance.now() - started,
            facesCreated: r.created?.faces?.length ?? 0,
            facesRemoved: r.removed?.faces?.length ?? 0,
        });
        return result;
    };
}

/** The `kernel` a script sees: the package, its verbs traced. */
function tracedKernel(record: (entry: TraceEntry) => void): typeof kernel {
    const api: Record<string, unknown> = { ...kernel };
    const draw: Record<string, unknown> = { ...kernel.draw };
    for (const name of TRACED_VERBS) {
        if (name.startsWith('draw.')) {
            const shape = name.slice(5);
            draw[shape] = traced(name, (kernel.draw as unknown as Record<string, AnyVerb>)[shape], record);
        } else {
            api[name] = traced(name, (kernel as unknown as Record<string, AnyVerb>)[name], record);
        }
    }
    api.draw = draw;
    return api as typeof kernel;
}

const MEDIA_TYPES: Record<string, string> = {
    svg: 'image/svg+xml', pdf: 'application/pdf', json: 'application/json', step: 'model/step', stp: 'model/step',
    txt: 'text/plain', csv: 'text/csv', dxf: 'image/vnd.dxf', ifc: 'application/x-step',
};

/**
 * The file `download(name, data)` offers. A string is written as UTF-8,
 * except for a `.pdf`, which `paperPdf` returns as single-byte characters.
 */
export function downloadOf(name: unknown, data: unknown): Download {
    if (typeof name !== 'string' || !/^[^/\\]{1,120}$/.test(name)) throw new Error('download(name, data): name must be a file name.');
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
    const type = MEDIA_TYPES[ext] ?? 'application/octet-stream';
    let bytes: Uint8Array;
    if (data instanceof Uint8Array) bytes = data.slice();
    else if (typeof data === 'string') {
        bytes = ext === 'pdf' ? Uint8Array.from(data, (c) => c.charCodeAt(0) & 0xff) : new TextEncoder().encode(data);
    } else if (typeof data === 'object' && data !== null) bytes = new TextEncoder().encode(JSON.stringify(data, null, 2));
    else throw new Error('download(name, data): data must be a string, a Uint8Array or a JSON value.');
    return { name, type, bytes };
}

/**
 * Run `source`. It sees `kernel` (`@commonplace-technologies/kernel`, its
 * verbs traced), `step` (`@commonplace-technologies/kernel-step`),
 * `ifc` (`@commonplace-technologies/kernel-ifc`), `file` (the file the page
 * opened, or null), `show(model, label?, matrix?)` to draw a model, `print(...values)` to write a
 * line, `showFlat(x, label?)` to draw a pattern flat and
 * `download(name, data)` to offer a file. `sink` hears each as it happens.
 */
export async function runScript(source: string, sink: RunSink = {}, file: OpenedFile | null = null): Promise<RunOutcome> {
    const outcome: RunOutcome = { lines: [], trace: [], shown: [], labels: [], matrices: [], flats: [], downloads: [] };
    const show = (mesh: unknown, label?: unknown, matrix?: unknown): void => {
        if (!(mesh instanceof kernel.Model) && !(mesh instanceof kernel.HalfEdgeMesh)) throw new Error('show(model) takes a Model.');
        const placed = matrix === undefined || matrix === null ? undefined : Array.from(matrix as ArrayLike<number>);
        if (placed && (placed.length !== 16 || !placed.every(Number.isFinite))) throw new Error('show(model, label, matrix): matrix must be 16 numbers, column-major.');
        const name = typeof label === 'string' && label !== '' ? label : `model ${outcome.shown.length + 1}`;
        outcome.shown.push(mesh);
        outcome.labels.push(name);
        outcome.matrices.push(placed);
        sink.show?.(mesh, name);
    };
    const print = (...values: unknown[]): void => {
        const line = values.map(text).join(' ');
        outcome.lines.push(line);
        sink.print?.(line);
    };
    const showFlat = (x: unknown, label?: unknown): void => {
        const name = typeof label === 'string' && label !== '' ? label : `flat ${outcome.flats.length + 1}`;
        outcome.flats.push({ label: name, svg: flatSVG(x) });
    };
    const download = (name: unknown, data: unknown): void => {
        outcome.downloads.push(downloadOf(name, data));
    };
    const record = (entry: TraceEntry): void => {
        outcome.trace.push(entry);
        sink.trace?.(entry);
    };
    try {
        await kernel.loadKernel();
        // A syntax error throws here, with no script line: engines do not name one.
        const script = compile(source);
        await script(tracedKernel(record), step, ifc, show, print, showFlat, download, file);
    } catch (error) {
        outcome.error = error instanceof Error ? error.message : String(error);
        const line = error instanceof Error ? stackLine(error.stack) : undefined;
        if (line !== undefined) outcome.errorLine = line - await lineOffset();
    }
    return outcome;
}

/** A mesh in one line: faces by surface kind, area, volume, what the validator says. */
export function describe(mesh: kernel.Model | kernel.HalfEdgeMesh): string {
    const q = kernel.kernelQuery(mesh);
    const kinds = new Map<string, number>();
    for (const id of q.faceIds()) {
        const kind = q.face(id)!.surface;
        kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    }
    const mass = kernel.computeMassProperties(mesh);
    const { problems } = kernel.validate(mesh);
    const byKind = [...kinds].sort().map(([k, n]) => `${n} ${k}`).join(', ');
    return `${q.counts().faceCount} faces (${byKind || 'none'}), area ${mass.area.toPrecision(6)}, `
        + `volume ${mass.volume === null ? 'open' : Math.abs(mass.volume).toPrecision(6)}, `
        + (problems.length === 0 ? 'validator clean' : `${problems.length} validator problems: ${problems[0].message}`);
}
