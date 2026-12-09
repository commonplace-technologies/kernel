/**
 * Sheet Parts: open a triangle mesh, split it into regions, span each
 * region with a developable part, lay the parts flat with glue flaps,
 * pack them onto sheets, and write DXF or SVG for a cutter. The view is
 * the kernel testbed's (`../testbed/view.ts`), so the model is drawn in
 * the house Technical style. Every setting recomputes at once.
 */
import './sheet-parts.css';
import { View, type ViewName } from '../testbed/view';
import { modelDrawing, partsDrawing } from './draw';
import { sheetSvg, toDxf } from './core/export';
import { bounds, type TriMesh } from './core/mesh';
import { readMeshFile } from './core/obj';
import { DEFAULTS, run, type Params, type Result } from './core/pipeline';
import { SAMPLES } from './core/samples';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const status = $('status');
const viewHost = $<HTMLDivElement>('view');
const flatPane = $<HTMLDivElement>('flat');
const view = new View(viewHost, () => {});

type Show = 'model' | 'parts' | 'sheets';
let show: Show = 'parts';
let mesh: TriMesh | null = null;
let meshName = '';
let result: Result | null = null;
let fitNext = true;

const sliders: [string, (v: number) => string][] = [
    ['sharp', (v) => `${v}°`], ['parts', (v) => (v === 0 ? 'Auto' : String(v))],
    ['flex', (v) => v.toFixed(2)], ['detail', (v) => v.toFixed(2)], ['flap', (v) => `${v} mm`],
];
for (const [id, fmt] of sliders) {
    const input = $<HTMLInputElement>(id), out = $<HTMLOutputElement>(`${id}-out`);
    input.addEventListener('input', () => { out.value = fmt(Number(input.value)); schedule(); });
}
for (const id of ['units', 'sheet', 'autosplit']) $(id).addEventListener('change', () => { fitNext = id === 'units'; schedule(); });

function params(): Params {
    const [w, h] = $<HTMLSelectElement>('sheet').value.split('x').map(Number);
    const detail = Number($<HTMLInputElement>('detail').value);
    return {
        ...DEFAULTS,
        unit: Number($<HTMLSelectElement>('units').value),
        sharpDeg: Number($<HTMLInputElement>('sharp').value),
        targetParts: Number($<HTMLInputElement>('parts').value),
        flex: Number($<HTMLInputElement>('flex').value),
        // Detail 0 thins outlines to 2% of the model's size, 1 to 0.05%.
        detail: 0.02 * Math.pow(0.025, detail),
        maxPoints: 40 + Math.round(50 * detail),
        flapDepth: Number($<HTMLInputElement>('flap').value),
        sheetW: w, sheetH: h,
        autoSplit: $<HTMLInputElement>('autosplit').checked,
    };
}

let timer = 0;
function schedule(): void {
    clearTimeout(timer);
    say('Working…');
    timer = window.setTimeout(compute, 30);
}

function say(text: string, error = false): void {
    status.textContent = text;
    if (error) status.dataset.state = 'error'; else delete status.dataset.state;
}

const mm = (x: number): string => (x >= 100 ? x.toFixed(0) : x.toFixed(1));

function compute(): void {
    if (!mesh) return;
    try {
        const p = params();
        result = run(mesh, p);
        const r = result;
        const problems = r.parts.filter((q) => q.problem).length;
        const oversize = r.sheets.placed.filter((q) => q.oversize).length;
        const notes = [problems ? `${problems} need attention` : '', oversize ? `${oversize} larger than the sheet` : ''].filter(Boolean).join('; ');
        say(`${meshName}: ${r.drawn.length} parts on ${r.sheets.count} sheet${r.sheets.count === 1 ? '' : 's'} in ${r.timeMs.toFixed(0)} ms${notes ? `; ${notes}` : ''}`, problems > 0);
        $('ro-parts').textContent = String(r.drawn.length);
        $('ro-sheets').textContent = String(r.sheets.count);
        $('ro-gap').textContent = `${mm(Math.max(0, ...r.parts.map((q) => q.deviation)))} mm`;
        const b = bounds(mesh);
        $('ro-size').textContent = b.size.map((s) => mm(s * p.unit)).join(' × ') + ' mm';
        $('ro-tris').textContent = String(r.top.nT);
        const checks: string[] = [];
        if (r.top.open) checks.push(`${r.top.open} open edges`);
        if (r.top.flipped) checks.push(`${r.top.flipped} edges between faces facing opposite ways`);
        if (r.top.nonManifold.length) checks.push(`${r.top.nonManifold.length} edges shared by three or more faces`);
        $('ro-checks').textContent = checks.length ? checks.join('. ') + '.' : 'A clean shell.';
        renderTable(r);
        render();
    } catch (e) {
        say((e as Error).message, true);
    }
}

function renderTable(r: Result): void {
    const body = $('parts-body');
    body.replaceChildren(...r.parts.map((q, i) => {
        const tr = document.createElement('tr');
        if (q.problem) tr.dataset.problem = 'true';
        const placed = r.sheets.placed.find((pl) => r.drawnPart[pl.part] === i);
        const note = q.problem ?? (placed?.oversize ? 'Larger than the sheet.' : '');
        for (const [text, num] of [[String(i + 1), false], [q.flat ? `${mm(q.size[0])} × ${mm(q.size[1])}` : '–', true], [q.flat ? mm(q.deviation) : '–', true], [note, false]] as const) {
            const td = document.createElement('td');
            td.textContent = text;
            if (num) td.className = 'house-num';
            tr.append(td);
        }
        return tr;
    }));
}

function render(): void {
    const r = result;
    document.querySelectorAll<HTMLButtonElement>('[data-show]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.show === show)));
    const flat = show === 'sheets';
    flatPane.hidden = !flat;
    viewHost.hidden = flat;
    document.querySelector<HTMLDivElement>('.view-tools')!.hidden = flat;
    if (!r) return;
    if (flat) {
        flatPane.replaceChildren(...Array.from({ length: r.sheets.count }, (_, s) => {
            const fig = document.createElement('figure');
            fig.innerHTML = sheetSvg(r.drawn, r.sheets, s, false);
            const cap = document.createElement('figcaption');
            const n = r.sheets.placed.filter((pl) => pl.sheet === s).length;
            cap.textContent = `Sheet ${s + 1} of ${r.sheets.count}: ${n} part${n === 1 ? '' : 's'}, ${r.sheets.width} × ${r.sheets.height} mm`;
            fig.append(cap);
            return fig;
        }));
        return;
    }
    view.setMeshes([show === 'model' ? modelDrawing(r) : partsDrawing(r, DEFAULTS.minFoldDeg)]);
    if (fitNext) { view.fit(); fitNext = false; }
}

document.querySelectorAll<HTMLButtonElement>('[data-show]').forEach((b) => b.addEventListener('click', () => { show = b.dataset.show as Show; render(); }));
document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.view === 'fit') view.fit(); else view.setView(b.dataset.view as ViewName);
}));
const projection = $<HTMLButtonElement>('projection');
projection.addEventListener('click', () => {
    const on = projection.getAttribute('aria-pressed') !== 'true';
    projection.setAttribute('aria-pressed', String(on));
    view.setParallel(on);
});
document.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'm') { show = 'model'; render(); } else if (k === 'p') { show = 'parts'; render(); } else if (k === 'l') { show = 'sheets'; render(); }
    else if (k === 'f') view.fit(); else if (k === '1') view.setView('top'); else if (k === '2') view.setView('front'); else if (k === '3') view.setView('iso');
});

function download(name: string, text: string, type: string): void {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const baseName = (): string => (meshName.replace(/\.[^.]+$/, '') || 'parts').replace(/[^\w-]+/g, '-');
$('export-dxf').addEventListener('click', () => {
    if (result) download(`${baseName()}-sheets.dxf`, toDxf(result.drawn, result.sheets, 50), 'application/dxf');
});
$('export-svg').addEventListener('click', () => {
    if (!result) return;
    for (let s = 0; s < result.sheets.count; s++) download(`${baseName()}-sheet-${s + 1}.svg`, sheetSvg(result.drawn, result.sheets, s, true), 'image/svg+xml');
});

function open(name: string, m: TriMesh, units?: string, parts?: number): void {
    mesh = m; meshName = name; fitNext = true;
    $('file-name').textContent = name;
    if (units) $<HTMLSelectElement>('units').value = units;
    if (parts !== undefined) { const p = $<HTMLInputElement>('parts'); p.value = String(parts); p.dispatchEvent(new Event('input')); }
    schedule();
}

async function openFile(file: File): Promise<void> {
    try {
        open(file.name, readMeshFile(file.name, await file.arrayBuffer()), undefined, 0);
        $<HTMLSelectElement>('sample').selectedIndex = -1;
    } catch (e) { say((e as Error).message, true); }
}
$<HTMLInputElement>('file').addEventListener('change', (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) void openFile(f);
});
const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('dragging'); });
drop.addEventListener('dragleave', () => drop.classList.remove('dragging'));
drop.addEventListener('drop', (e) => {
    e.preventDefault(); drop.classList.remove('dragging');
    const f = e.dataTransfer?.files[0];
    if (f) void openFile(f);
});

const sample = $<HTMLSelectElement>('sample');
sample.append(...SAMPLES.map((s, i) => new Option(s.name, String(i))));
sample.addEventListener('change', () => { const s = SAMPLES[Number(sample.value)]; open(s.name, s.make(), '1', s.parts); });
open(SAMPLES[0].name, SAMPLES[0].make(), '1', SAMPLES[0].parts);
