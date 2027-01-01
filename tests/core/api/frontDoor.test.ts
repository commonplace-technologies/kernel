/**
 * Each public name no other test named, called through its package's
 * entry as a user calls it. `census.test.ts` holds the count: a new
 * public value needs a test that imports it from its entry.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
    LENGTH_UNITS, MESH_DOCUMENT_FORMAT, MESH_FORMAT_VERSION, METERS_PER_LENGTH_UNIT, MODEL_DOCUMENT_FORMAT, MODEL_FORMAT_VERSION,
    Model, TRANSFORM_REFUSAL_CODES, draw, loadKernel, paperModel, paperPageSvg, paperPagesPdf, paperPdf, query, saveModel,
    serveVerbs, transformEntities, unite, view, viewDrawing, viewStyles, type Model as ModelType,
} from '@commonplace-technologies/kernel';
import { patternWoven, type MaterialSpec } from '@commonplace-technologies/kernel/fabrication';
import { readStl, serveStlReads, writeStl } from '../../../packages/kernel-stl/src/index';
import { readStep, serveStepReads, writeStep } from '../../../packages/kernel-step/src/index';
import { read3dm, serve3dmReads, write3dm } from '../../../packages/kernel-3dm/src/index';
import { JOIN_TOLERANCE, alignmentFromDesign } from '../../../packages/kernel-civil/src/index';

type P = [number, number, number];

/** A worker that runs in this process: each message copied, as a real worker's is, and handed over a turn later. */
interface FakeWorker {
    onmessage: ((event: { data: unknown }) => void) | null;
    onerror: ((event: unknown) => void) | null;
    postMessage(message: unknown): void;
    terminate(): void;
}
interface FakeScope {
    onmessage: ((event: { data: unknown }) => void) | null;
    postMessage(message: unknown): void;
}

/**
 * Workers whose script is `serve(scope)`, the one line a user's worker holds.
 */
function workersServing(serve: (scope: FakeScope) => void) {
    const made: FakeWorker[] = [];
    return {
        made,
        count: 1,
        create(): FakeWorker {
            let ended = false;
            const scope: FakeScope = {
                onmessage: null,
                postMessage: (m) => { setTimeout(() => { if (!ended) w.onmessage?.({ data: structuredClone(m) }); }); },
            };
            const w: FakeWorker = {
                onmessage: null,
                onerror: null,
                postMessage: (m) => { setTimeout(() => { if (!ended) scope.onmessage?.({ data: structuredClone(m) }); }); },
                terminate: () => { ended = true; },
            };
            serve(scope);
            made.push(w);
            return w;
        },
    };
}

async function box(corner: P = [0, 0, 0], size: P = [1, 2, 1]): Promise<ModelType> {
    const model = new Model();
    const [x, y, z] = corner;
    const [a, b, c] = size;
    const r = await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[x, y, z], [x + a, y, z], [x + a, y + b, z], [x, y + b, z]] }, height: c });
    expect(r.ok).toBe(true);
    return model;
}

async function square(): Promise<ModelType> {
    const model = new Model();
    const r = await draw.rectangle(model, { corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] });
    expect(r.ok).toBe(true);
    return model;
}

/** Each body's face, edge and vertex counts, the shape a read compares by. */
const shape = (bodies: readonly { readonly model: ModelType }[]) => bodies.map((b) => query(b.model).counts());

beforeAll(async () => { await loadKernel(); });

describe('length units', () => {
    it('LENGTH_UNITS lists every unit METERS_PER_LENGTH_UNIT converts, metric smallest first', () => {
        expect([...LENGTH_UNITS].sort()).toEqual(Object.keys(METERS_PER_LENGTH_UNIT).sort());
        const metric = LENGTH_UNITS.filter((u) => u.endsWith('m'));
        for (let i = 1; i < metric.length; i++) expect(METERS_PER_LENGTH_UNIT[metric[i]]).toBeGreaterThan(METERS_PER_LENGTH_UNIT[metric[i - 1]]);
    });

    it('METERS_PER_LENGTH_UNIT holds the exact international definitions', () => {
        expect(METERS_PER_LENGTH_UNIT).toEqual({ mm: 0.001, cm: 0.01, m: 1, in: 0.0254, ft: 0.3048 });
    });
});

describe('the earlier names of the model format', () => {
    it('MESH_DOCUMENT_FORMAT and MESH_FORMAT_VERSION are what saveModel writes', async () => {
        expect(MESH_DOCUMENT_FORMAT).toBe(MODEL_DOCUMENT_FORMAT);
        expect(MESH_FORMAT_VERSION).toBe(MODEL_FORMAT_VERSION);
        const doc = saveModel(await box()) as unknown as { format: unknown; formatVersion: unknown };
        expect(doc.format).toBe(MESH_DOCUMENT_FORMAT);
        expect(doc.formatVersion).toBe(MESH_FORMAT_VERSION);
    });
});

describe('TRANSFORM_REFUSAL_CODES', () => {
    it('holds the codes transformEntities refuses with, and no code twice', async () => {
        expect(new Set(TRANSFORM_REFUSAL_CODES).size).toBe(TRANSFORM_REFUSAL_CODES.length);
        const model = await box();
        const vertex = query(model).vertexIds()[0];
        const mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        const still = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        const asked = [
            await transformEntities(model, { entityIds: ['no-such-entity'], matrix: still } as never),
            await transformEntities(model, { entityIds: [vertex], matrix: mirror } as never),
            await transformEntities(model, { entityIds: [vertex], matrix: still } as never),
        ];
        const codes = asked.map((r) => (r.ok ? 'ok' : r.error.code));
        expect(codes.every((c) => (TRANSFORM_REFUSAL_CODES as readonly string[]).includes(c)), codes.join(', ')).toBe(true);
    });
});

describe('paper pages', () => {
    it('paperPageSvg draws a page in millimeters, one layer per line type', async () => {
        const paper = paperModel(await box());
        expect(paper.pages.length).toBeGreaterThan(0);
        const page = paper.pages[0];
        const svg = paperPageSvg(page);
        expect(svg.startsWith('<svg') || svg.startsWith('<?xml')).toBe(true);
        expect(svg).toContain(`${page.width}mm`);
        expect(svg).toMatch(/cut/);
        expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
    });

    it('paperPdf writes every page as one Latin-1 PDF', async () => {
        const paper = paperModel(await box());
        const pdf = paperPdf(paper, 'A box');
        expect(pdf.startsWith('%PDF-')).toBe(true);
        expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
        expect([...pdf].every((c) => c.charCodeAt(0) < 256)).toBe(true);
        expect(pdf.match(/\/Type\s*\/Page\b/g)?.length).toBe(paper.pages.length);
    });

    it('paperPagesPdf takes paper pages and view drawings together', async () => {
        const model = await box();
        const paper = paperModel(model);
        const view = viewDrawing(model, { direction: [1, 1, -1] });
        expect(paperPagesPdf(paper.pages, 'A box')).toBe(paperPdf(paper, 'A box'));
        const both = paperPagesPdf([...paper.pages, view], 'A box');
        expect(both.match(/\/Type\s*\/Page\b/g)?.length).toBe(paper.pages.length + 1);
    });
});

describe('view', () => {
    it('sees a 1 x 2 x 1 box from above as one 1 x 2 face, and hides the far edges from an oblique eye', async () => {
        const model = await box();
        const top = view(model, { direction: [0, 0, -1] });
        expect(top.frame.forward).toEqual([0, 0, -1]);
        const area = top.faces.reduce((sum, f) => sum + f.area, 0);
        expect(area).toBeCloseTo(2, 9);
        const oblique = view(model, { direction: [1, 1, -1] });
        expect(oblique.lines.some((l) => l.hidden)).toBe(true);
        expect(oblique.lines.some((l) => !l.hidden)).toBe(true);
        expect(() => view(model, { direction: [0, 0, 0] })).toThrow(TypeError);
    });
});

describe('viewStyles', () => {
    it('names the four house styles, frozen, and each draws a view', async () => {
        expect(Object.keys(viewStyles).sort()).toEqual(['cad', 'diagrammatic', 'sketching', 'technical']);
        expect(Object.isFrozen(viewStyles)).toBe(true);
        const model = await box();
        for (const name of Object.keys(viewStyles) as (keyof typeof viewStyles)[]) {
            const d = viewDrawing(model, { direction: [1, 1, -1], style: viewStyles[name] });
            expect(d.lines.length).toBeGreaterThan(0);
        }
    });
});

describe('serveVerbs', () => {
    it('serves a verb on a worker with the answer the page gives', async () => {
        const [a, b] = [await box(), await box()];
        const [otherA, otherB] = [await box([0.5, 0, 0]), await box([0.5, 0, 0])];
        const workers = workersServing((scope) => serveVerbs(scope as never));
        const onPage = await unite(b, { other: otherB });
        const onWorker = await unite(a, { other: otherA }, { workers: workers as never });
        expect(onPage.ok && onWorker.ok).toBe(true);
        expect(workers.made).toHaveLength(1);
        expect(query(a).counts()).toEqual(query(b).counts());
        expect(query(a).bodies().length).toBe(1);
    });
});

describe('the readers on a worker', () => {
    it('serveStlReads reads what readStl reads on the page', async () => {
        const written = writeStl([{ model: await box() }]);
        if (!written.ok) throw new Error('writeStl refused');
        const onPage = await readStl(written.bytes);
        const onWorker = await readStl(written.bytes, { workers: workersServing((s) => serveStlReads(s as never)) as never });
        expect(onPage.ok && onWorker.ok).toBe(true);
        if (onPage.ok && onWorker.ok) expect(shape(onWorker.bodies)).toEqual(shape(onPage.bodies));
    });

    it('serveStepReads reads what readStep reads on the page', async () => {
        const written = await writeStep([{ model: await box() }]);
        if (!written.ok) throw new Error('writeStep refused');
        const bytes = new TextEncoder().encode(written.text);
        const onPage = await readStep(bytes);
        const onWorker = await readStep(bytes, { workers: workersServing((s) => serveStepReads(s as never)) as never });
        expect(onPage.ok && onWorker.ok).toBe(true);
        if (onPage.ok && onWorker.ok) expect(shape(onWorker.bodies)).toEqual(shape(onPage.bodies));
    });

    it('serve3dmReads reads what read3dm reads on the page', async () => {
        const written = await write3dm([{ model: await box() }]);
        if (!written.ok) throw new Error('write3dm refused');
        const onPage = await read3dm(written.bytes);
        const onWorker = await read3dm(written.bytes, { workers: workersServing((s) => serve3dmReads(s as never)) as never });
        expect(onPage.ok && onWorker.ok).toBe(true);
        if (onPage.ok && onWorker.ok) expect(shape(onWorker.bodies)).toEqual(shape(onPage.bodies));
    });
});

describe('patternWoven', () => {
    const cloth: MaterialSpec = {
        id: 'test-cloth', name: 'Test cloth', direction: 'warp',
        stretch: { along: { tension: 0.01, compression: 0.01 }, across: { tension: 0.01, compression: 0.01 } },
        bias: { maxShearDegrees: 20 }, fiberStrain: 0,
        seams: [{ type: 'sewn', allowance: 0.015 }],
        stock: { form: 'roll', width: 1.5 },
        thickness: 0.0005, kerf: 0,
    } as MaterialSpec;

    it('cuts a flat face as one panel with no shear', async () => {
        const model = await square();
        const faceId = query(model).faceIds()[0];
        const r = patternWoven(model, { faceId, material: cloth }, { markSpacing: 0.1 });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.pattern.faceId).toBe(faceId);
        expect(r.pattern.panels).toHaveLength(1);
        expect(r.pattern.panels[0].maxShearDegrees).toBeLessThan(1e-6);
        expect(r.pattern.withinLimits).toBe(true);
    });

    it('refuses a material with no bias limit, and an unknown face, with a code', async () => {
        const model = await square();
        const faceId = query(model).faceIds()[0];
        const { bias: _bias, ...sheet } = cloth;
        const noBias = patternWoven(model, { faceId, material: sheet as MaterialSpec }, { markSpacing: 0.1 });
        expect(noBias.ok ? 'ok' : noBias.error.code).toBe('no-bias-limit');
        const unknown = patternWoven(model, { faceId: 'no-such-face', material: cloth }, { markSpacing: 0.1 });
        expect(unknown.ok).toBe(false);
    });
});

describe('JOIN_TOLERANCE', () => {
    const line = (x: number, length: number) => ({ kind: 'LINE', start: [x, 0], startDirection: 0, length }) as const;

    it('joins two segments a gap under it apart, and reports a gap over it', () => {
        expect(JOIN_TOLERANCE).toBeGreaterThan(0);
        expect(JOIN_TOLERANCE).toBeLessThan(1e-3);
        const under = alignmentFromDesign({ horizontal: [line(0, 10), line(10 + JOIN_TOLERANCE / 2, 10)] } as never);
        const over = alignmentFromDesign({ horizontal: [line(0, 10), line(10 + JOIN_TOLERANCE * 4, 10)] } as never);
        expect(under.gaps).toEqual([]);
        expect(over.gaps).toHaveLength(1);
    });
});
