/**
 * The testbed page: a script box, Run and Stop, the view of what the
 * script showed, and a panel with what it printed (Output) and what a
 * click picked (Inspect). The script runs in a worker (`runner.ts`,
 * `run.worker.ts`), which owns the kernel and every mesh; this page holds
 * only what it draws (`view.ts`). Styled by its own stylesheet
 * (`testbed.css`) in the house style, from the design system's tokens and
 * components: light or dark as the system is.
 */
import './testbed.css';
import { convert, type Conversion } from './convert';
import { monacoEditor, textareaEditor, type ScriptEditor } from './editor';
import { EXAMPLES } from './examples';
import { Inspector, type EntityKind } from './inspector';
import type { InspectRequest } from './inspect';
import type { MeshDrawing } from './protocol';
import type { Download, FlatDrawing, OpenedFile, TraceEntry } from './run';
import { Runner, type RunEnd } from './runner';
import { View, type Entity, type ViewName } from './view';

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const picker = byId<HTMLSelectElement>('example');
const textarea = byId<HTMLTextAreaElement>('source');
const runButton = byId<HTMLButtonElement>('run');
const stopButton = byId<HTMLButtonElement>('stop');
const limitPicker = byId<HTMLSelectElement>('limit');
const status = byId<HTMLSpanElement>('status');
const output = byId<HTMLPreElement>('output');
const inspectPane = byId<HTMLDivElement>('inspect');
const viewHost = byId<HTMLDivElement>('view');
const projectionButton = byId<HTMLButtonElement>('projection');
const softButton = byId<HTMLButtonElement>('soft');
const stageSwitch = byId<HTMLDivElement>('stage-switch');
const showModelButton = byId<HTMLButtonElement>('show-model');
const showFlatButton = byId<HTMLButtonElement>('show-flat');
const flatPane = byId<HTMLDivElement>('flat');

const openFileButton = byId<HTMLButtonElement>('open-file');
const fileInput = byId<HTMLInputElement>('file');
const fileName = byId<HTMLSpanElement>('file-name');

const runner = new Runner();
let meshes: readonly MeshDrawing[] = [];
/** The file the page opened: the script reads it as `file`. Kept for every run until another is opened. */
let opened: OpenedFile | null = null;
openFileButton.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', async () => {
    const chosen = fileInput.files?.[0];
    if (!chosen) return;
    opened = { name: chosen.name, bytes: new Uint8Array(await chosen.arrayBuffer()) };
    fileName.textContent = `${chosen.name} (${(chosen.size / 1e6).toFixed(1)} MB)`;
    fileInput.value = '';
});

// --- Tabs ----------------------------------------------------------------------
const tabs = [byId<HTMLButtonElement>('tab-output'), byId<HTMLButtonElement>('tab-inspect')];
function selectTab(tab: HTMLButtonElement, focus = false): void {
    for (const t of tabs) {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        byId(t.getAttribute('aria-controls')!).hidden = !on;
    }
    if (focus) tab.focus();
}
tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
        event.preventDefault();
        selectTab(tabs[(i + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length], true);
    });
});

// --- The view and the Inspector ------------------------------------------------
const kindOf = (mesh: number, id: string): EntityKind | null => {
    const m = meshes[mesh];
    if (!m) return null;
    if (m.faceIds.includes(id)) return 'face';
    if (m.edgeIds.includes(id)) return 'edge';
    if (m.vertexIds.includes(id)) return 'vertex';
    return null;
};

let inspectGeneration = 0;
/** Inspect `request` and highlight what it names; the newest request wins. `reveal` opens the Inspect tab. */
async function inspect(request: InspectRequest, reveal = true): Promise<void> {
    const mine = ++inspectGeneration;
    const inspection = await runner.inspect(request);
    if (mine !== inspectGeneration) return;
    if (!inspection) {
        if (request.kind === 'pick') return;
        inspector.clear('That is no longer in the model.');
        view.setPicked(null);
        return;
    }
    inspector.show(inspection);
    view.setPicked(inspection.entity.kind === 'mesh' ? null : { mesh: inspection.mesh, ...inspection.entity } as Entity);
    if (reveal) selectTab(tabs[1]);
}

const inspector = new Inspector(inspectPane, kindOf, (mesh, kind, id) => void inspect({ kind, mesh, id }));
inspector.clear('Click a face, edge or corner in the view to read it through query.');

const view = new View(viewHost, {
    label: 'Model',
    helpId: 'view-help',
    onPick: (ray) => {
        if (ray) void inspect({ kind: 'pick', ...ray });
        else if (meshes.length > 0) void inspect({ kind: 'mesh', mesh: 0 });
    },
    // The corner's menu switches the projection too.
    onProjection: (parallel) => projectionButton.setAttribute('aria-pressed', String(parallel)),
});

const showView = (name: ViewName | 'fit'): void => {
    if (name === 'fit') view.fit(); else view.setView(name);
};
const toggleProjection = (): void => view.setParallel(!view.isParallel);
projectionButton.addEventListener('click', toggleProjection);
const toggleSoft = (): void => {
    view.setSoftVisible(!view.showSoft);
    softButton.setAttribute('aria-pressed', String(view.showSoft));
};
softButton.addEventListener('click', toggleSoft);

// --- Model or Flat ---------------------------------------------------------------
/** Blob URLs of the last run's flat drawings and files, revoked when the next run reports. */
let blobUrls: string[] = [];
const blobUrl = (parts: BlobPart[], type: string): string => {
    const url = URL.createObjectURL(new Blob(parts, { type }));
    blobUrls.push(url);
    return url;
};
function showStage(flat: boolean): void {
    if (flat && flatPane.childElementCount === 0) return;
    viewHost.hidden = flat;
    flatPane.hidden = !flat;
    showModelButton.setAttribute('aria-checked', String(!flat));
    showFlatButton.setAttribute('aria-checked', String(flat));
}
showModelButton.addEventListener('click', () => showStage(false));
showFlatButton.addEventListener('click', () => showStage(true));

/** Draw the run's flat patterns; the switch shows only when there are some. */
function setFlats(flats: readonly FlatDrawing[]): void {
    flatPane.replaceChildren(...flats.map((f) => {
        const figure = document.createElement('figure');
        const img = document.createElement('img');
        img.src = blobUrl([f.svg], 'image/svg+xml');
        img.alt = `Flat pattern: ${f.label}`;
        const caption = document.createElement('figcaption');
        caption.textContent = f.label;
        figure.append(img, caption);
        return figure;
    }));
    stageSwitch.hidden = flats.length === 0;
}

/** A line in Output with a link that saves `file`. */
function downloadLine(file: Download): void {
    const span = line('', 'download');
    const a = document.createElement('a');
    a.href = blobUrl([file.bytes as Uint8Array<ArrayBuffer>], file.type);
    a.download = file.name;
    a.textContent = `Save ${file.name}`;
    span.replaceChildren('↓ ', a, ` (${file.bytes.length.toLocaleString()} bytes)\n`);
}

// --- The script ----------------------------------------------------------------
const line = (text: string, kind = ''): HTMLSpanElement => {
    const span = document.createElement('span');
    span.textContent = `${text}\n`;
    if (kind) span.className = kind;
    output.append(span);
    return span;
};
const seconds = (ms: number): string => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const faceCount = (n: number): string => `${n} face${n === 1 ? '' : 's'}`;

/** A verb call as a line: what it did, how long, and for a refusal its code and message. */
function traceLine(entry: TraceEntry): void {
    const mark = entry.outcome === 'refused' ? '✕' : entry.outcome === 'preview' ? '○' : '✓';
    const faces = entry.outcome === 'refused' ? entry.code ?? ''
        : [entry.facesCreated ? `+${faceCount(entry.facesCreated)}` : '', entry.facesRemoved ? `−${faceCount(entry.facesRemoved)}` : ''].filter(Boolean).join(' ');
    line(`${mark} ${entry.verb.padEnd(18)} ${entry.outcome.padEnd(9)} ${seconds(entry.ms).padStart(7)}  ${faces}`.trimEnd(), `trace ${entry.outcome}`);
    if (entry.outcome === 'refused') line(`  ${entry.message ? `${entry.message} ` : ''}The model is unchanged.`, 'trace-message');
}

let refusals = 0;
/** The latest run; a run replaced by a newer one (a preset picked mid-run) reports nothing. */
let generation = 0;
const setStatus = (text: string): void => {
    status.textContent = text;
    status.dataset.state = /^(Error|Timed out)/.test(text) ? 'error' : '';
};

/** Run the script. Ignored while a run is in flight; the buttons are always restored. */
async function run(): Promise<void> {
    if (runner.running) return;
    const mine = ++generation;
    inspectGeneration++;
    runButton.hidden = true;
    stopButton.hidden = false;
    output.textContent = '';
    refusals = 0;
    selectTab(tabs[0]);
    setStatus('Loading kernel');
    let end: RunEnd | undefined;
    try {
        runner.timeLimitMs = Number(limitPicker.value) * 1000;
        script.markError(undefined);
        end = await runner.run(script.value, {
            started: () => setStatus('Running'),
            print: (text) => line(text),
            trace: (entry) => { if (entry.outcome === 'refused') refusals++; traceLine(entry); },
        }, opened);
    } catch (error) {
        end = { status: 'failed', message: error instanceof Error ? error.message : String(error) };
    } finally {
        if (mine === generation) {
            runButton.hidden = false;
            stopButton.hidden = true;
        }
    }
    if (mine !== generation) return;
    report(end);
    document.body.dataset.ran = String(Number(document.body.dataset.ran ?? 0) + 1);
}

/** Say how the run ended, and draw what it showed. */
function report(end: RunEnd): void {
    const refused = refusals ? `, ${refusals} refusal${refusals > 1 ? 's' : ''}` : '';
    meshes = end.status === 'done' ? end.meshes : [];
    for (const url of blobUrls) URL.revokeObjectURL(url);
    blobUrls = [];
    const flats = end.status === 'done' ? end.flats : [];
    setFlats(flats);
    if (end.status === 'done') {
        // A model of many bodies (an IFC building) lists its first ones and counts the rest.
        const LISTED = 40;
        for (const mesh of end.meshes.slice(0, LISTED)) line(`${end.meshes.length > 1 ? `${mesh.label}: ` : ''}${mesh.summary}`, 'mesh');
        if (end.meshes.length > LISTED) line(`… and ${end.meshes.length - LISTED} more meshes.`, 'mesh');
        if (flats.length > 0) line(`${flats.length === 1 ? 'One flat pattern' : `${flats.length} flat patterns`}: press Flat (L) above the view.`, 'mesh');
        for (const file of end.downloads) downloadLine(file);
        if (end.error !== undefined) {
            line(`Error${end.errorLine !== undefined ? ` on line ${end.errorLine}` : ''}: ${end.error}`, 'error');
            script.markError(end.errorLine, end.error);
            setStatus(`Error${refused}`);
        } else {
            if (end.meshes.length === 0 && flats.length === 0) line('Nothing shown: call show(model) to draw a model.', 'mesh');
            setStatus(`Done in ${seconds(end.ms)}${refused}`);
        }
    } else if (end.status === 'failed') {
        line(`Error: ${end.message}`, 'error');
        setStatus('Error');
    } else {
        const verb = end.status === 'stopped' ? 'Stopped' : 'Timed out';
        line(`${verb} after ${seconds(end.ms)}. The worker was restarted; nothing from this run is shown.`, 'error');
        setStatus(verb);
    }
    // A run that drew only flat patterns opens on them; otherwise on the model.
    showStage(meshes.length === 0 && flats.length > 0);
    view.setMeshes(meshes);
    view.canvas.setAttribute('aria-label', meshes.length === 0 ? 'Model: nothing shown'
        : `Model: ${meshes.map((m) => `${m.label}, ${m.faceIds.length} faces`).join('; ')}`);
    if (meshes.length > 0) void inspect({ kind: 'mesh', mesh: 0 }, false);
    else inspector.clear('Nothing shown.');
}

for (const group of [...new Set(EXAMPLES.map((e) => e.group))]) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = group;
    for (const example of EXAMPLES.filter((e) => e.group === group)) optgroup.append(new Option(example.title, example.id));
    picker.append(optgroup);
}
const load = (id: string): void => {
    const example = EXAMPLES.find((e) => e.id === id) ?? EXAMPLES[0];
    picker.value = example.id;
    script.value = example.source;
};
picker.addEventListener('change', () => {
    // A new preset replaces a run in flight.
    runner.stop();
    load(picker.value);
    void run();
});
runButton.addEventListener('click', () => void run());
stopButton.addEventListener('click', () => runner.stop());

// The script box until Monaco has loaded (after the first run), and for good if it cannot.
let script: ScriptEditor = textareaEditor(textarea, () => void run());

// --- A script written for 0.1 ------------------------------------------------------
const from01 = byId<HTMLDivElement>('from-01');
const from01Title = byId<HTMLDivElement>('from-01-title');
const from01Text = byId<HTMLDivElement>('from-01-text');
const convertButton = byId<HTMLButtonElement>('convert');
/** The script text the person said "Not now" to; the notice stays away until the text changes. */
let declined: string | null = null;
/** The conversion the notice offers, for the text it was made from. */
let offered: { text: string; conversion: Conversion } | null = null;
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Offer to convert when the script uses names from 0.1; say nothing otherwise. */
function checkFrom01(): void {
    const text = script.value;
    const conversion = convert(text);
    const found = conversion.changes.length + conversion.notes.length;
    if (found === 0 || text === declined) { from01.hidden = true; offered = null; script.markNotes([]); return; }
    offered = { text, conversion };
    from01Title.textContent = conversion.changes.length === 0 ? 'Still written for kernel 0.1 in places' : 'Written for kernel 0.1';
    from01Text.textContent = conversion.changes.length === 0
        ? `${plural(conversion.notes.length, 'place uses', 'places use')} a 0.1 name with no one-word replacement. Each is marked in the script with what to write in 0.2.`
        : `Its names and operands can be changed to 0.2 for you (${plural(conversion.changes.length, 'change', 'changes')}).`
          + (conversion.notes.length > 0 ? ` ${plural(conversion.notes.length, 'other place needs', 'other places need')} you; each is marked in the script with what to write in 0.2.` : '');
    convertButton.hidden = conversion.changes.length === 0;
    from01.hidden = false;
    script.markNotes(conversion.notes);
}

convertButton.addEventListener('click', () => {
    if (!offered) return;
    const { conversion } = offered;
    script.replace(conversion.source);
    // Notes are on the converted text's lines from here on.
    const after = convert(conversion.source);
    script.markNotes(after.notes);
    output.textContent = '';
    selectTab(tabs[0]);
    line(`Converted from 0.1: ${plural(conversion.changes.length, 'change', 'changes')}. Ctrl+Z or Cmd+Z in the script puts the 0.1 text back.`, 'converted');
    for (const change of conversion.changes) line(`  line ${change.line}: ${change.from.trim()} → ${change.to.trim()}`, 'converted');
    if (after.notes.length > 0) {
        line(`Still to do by hand (${after.notes.length}), marked in the script:`, 'by-hand');
        for (const note of after.notes) line(`  line ${note.line}, ${note.name}: ${note.message}`);
    }
    script.focus();
});
byId<HTMLButtonElement>('convert-later').addEventListener('click', () => {
    declined = script.value;
    from01.hidden = true;
    script.markNotes([]);
});
let checkTimer = 0;
const watchScript = (editor: ScriptEditor): void => editor.onChange(() => {
    clearTimeout(checkTimer);
    checkTimer = window.setTimeout(checkFrom01, 300);
});
watchScript(script);

// Page keys: Esc stops a run or clears the pick; view keys when not typing.
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
        if (runner.running) { event.preventDefault(); runner.stop(); }
        else if (!document.activeElement?.closest('.editor, textarea')) { inspectGeneration++; view.setPicked(null); }
        return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const typing = !!target?.closest('textarea, select, input, .editor');
    if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
    const keys: Record<string, () => void> = {
        f: () => showView('fit'), 1: () => showView('top'), 2: () => showView('front'), 3: () => showView('iso'),
        p: toggleProjection, s: toggleSoft, m: () => showStage(false), l: () => showStage(true),
    };
    const act = keys[event.key.toLowerCase()];
    if (act) { event.preventDefault(); act(); }
});

load(new URLSearchParams(location.search).get('example') ?? EXAMPLES[0].id);
runner.warm();
void run().then(async () => {
    const monaco = await monacoEditor(textarea, () => void run());
    if (monaco) { script = monaco; watchScript(script); checkFrom01(); }
});
