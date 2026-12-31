/**
 * kernel-dxf: a drawing written and read back is the drawing; a paper
 * model's page is written with its true curves; the reader places blocks,
 * mirrored arcs and bulges. With `DXF_CHECK_DIR` set, the files written
 * here are left there with what each should hold, for an independent
 * reader (scripts/dxf/check.py, ezdxf) to check.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Face } from '@commonplace-technologies/kernel/step-support';
import type { BezierCurve } from '../../kernel/src/core/half-edge/EdgeCurve';
import { makeTangentDevelopableFace } from '../../kernel/src/core/half-edge/CurvedSurfaceBuilders';
import { loadDevelopedArcEvaluator } from '../../kernel/src/core/half-edge/DevelopedArcCore';
import { revolveOpenProfile } from '../../kernel/src/core/half-edge/Revolve';
import { exactRevolutionWalls, revolveStations } from '../../kernel/src/core/half-edge/RevolveExact';
import { Vector3 } from '@commonplace-technologies/kernel/step-support';
import { loadKernel } from '@commonplace-technologies/kernel/step-support';
import { draw, meshVerbContext, offset, paperModel, validate } from '../../kernel/src/core/kernelApi';
import { drawDxf, PAGE_DXF_TEXT_BY_KIND, paperPageDxf, readDxf, writeDxf, type DxfDrawing, type DxfEntity } from './dxfApi';
import { viewDrawing } from '../../kernel/src/core/viewApi';
import { bulgeArc } from './dxfRead';
import { bezierPieces, drawableCubics } from './dxfDraw';

/** What a DXF read left out, by type, from its ledger. */
const leftOut = (r: { readonly ledger: readonly { readonly subject: string; readonly count?: number }[] }): Record<string, number> =>
    Object.fromEntries(r.ledger.map((e) => [e.subject, e.count ?? 0]));

/** The text `writeDxf` wrote; a refusal fails the test. */
function written(d: DxfDrawing): string {
    const w = writeDxf(d);
    if (!w.ok) throw new Error(`writeDxf refused: ${w.error.message}`);
    return w.text;
}

beforeAll(async () => { await loadKernel(); await loadDevelopedArcEvaluator(); });

const CHECK_DIR = process.env.DXF_CHECK_DIR;
/** Leave a written file and the drawing it holds for the independent check. */
function leave(name: string, text: string, drawing: DxfDrawing): void {
    if (!CHECK_DIR) return;
    mkdirSync(CHECK_DIR, { recursive: true });
    writeFileSync(join(CHECK_DIR, `${name}.dxf`), text);
    writeFileSync(join(CHECK_DIR, `${name}.json`), JSON.stringify(drawing));
}

const every: DxfDrawing = {
    units: 'mm',
    layers: [{ name: 'cut', color: 1 }, { name: 'valley', color: 3, lineType: 'DASHED' }, { name: 'mountain', color: 5, lineType: 'DASHDOT' }],
    entities: [
        { kind: 'line', layer: 'cut', from: [0, 0], to: [100.125, 0.1 + 0.2] },
        { kind: 'circle', layer: 'cut', center: [50, 50], radius: 12.5 },
        { kind: 'arc', layer: 'valley', center: [-20, 10], radius: 7, startDegrees: 315, endDegrees: 45 },
        { kind: 'ellipse', layer: 'mountain', center: [30, -40], majorAxis: [15 * Math.cos(0.3), 15 * Math.sin(0.3)], ratio: 0.4, startParam: 1, endParam: 5 },
        { kind: 'spline', layer: 'cut', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2], controls: [[0, 0], [10, 20], [20, -5], [30, 0], [40, 5], [50, 30], [60, 0]] },
        { kind: 'spline', layer: 'cut', degree: 2, knots: [0, 0, 0, 1, 1, 1], controls: [[100, 0], [100, 100], [0, 100]], weights: [1, Math.SQRT1_2, 1] },
        { kind: 'polyline', layer: 'cut', points: [[0, 0], [10, 0], [10, 10], [0, 10]], bulges: [0, 0.5, 0, -1], closed: true },
        { kind: 'polyline', layer: 'valley', points: [[5, 5], [6, 7], [8, 4]], closed: false },
        { kind: 'text', layer: 'text', at: [3, 4], height: 2.5, degrees: 30, text: '12 · 90°' },
    ],
};

/** Where an arc, ellipse or spline starts and ends. */
function endsOf(e: DxfEntity): [readonly number[], readonly number[]] {
    switch (e.kind) {
        case 'arc': return [0, 1].map((i) => { const a = (i ? e.endDegrees : e.startDegrees) / 180 * Math.PI; return [e.center[0] + e.radius * Math.cos(a), e.center[1] + e.radius * Math.sin(a)]; }) as [number[], number[]];
        case 'ellipse': {
            const m = e.majorAxis, r = e.ratio;
            return [e.startParam, e.endParam].map((t) => [e.center[0] + Math.cos(t) * m[0] - Math.sin(t) * m[1] * r, e.center[1] + Math.cos(t) * m[1] + Math.sin(t) * m[0] * r]) as [number[], number[]];
        }
        case 'spline': return [e.controls[0], e.controls[e.controls.length - 1]];
        default: throw new Error(e.kind);
    }
}

describe('kernel-dxf', () => {
    it('writes and reads back every kind of entity exactly', async () => {
        const text = written(every);
        leave('every-entity', text, every);
        const back = await readDxf(text);
        if (!back.ok) throw new Error(back.error.message);
        expect(back.version).toBe('AC1015');
        expect(leftOut(back)).toEqual({});
        expect(back.drawing.units).toBe('mm');
        expect(back.drawing.entities).toEqual(every.entities.map((e) =>
            // Arcs come back with their angles through radians; within rounding.
            e.kind === 'arc' ? { ...e, startDegrees: expect.closeTo(e.startDegrees, 10), endDegrees: expect.closeTo(e.endDegrees, 10) } : e));
        const layers = new Map(back.drawing.layers.map((l) => [l.name, l]));
        expect(layers.get('valley')).toEqual({ name: 'valley', color: 3, lineType: 'DASHED' });
        expect(layers.has('text')).toBe(true);
        // Read as bytes too (an AutoCAD 2000 file is Windows-1252).
        const bytes = await readDxf(new TextEncoder().encode(text));
        expect(bytes.ok && bytes.drawing.entities.length).toBe(every.entities.length);
    });

    it('a can on paper: its lids are written as circles', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        await draw.circle(ctx, { center: [0, 0, 0], radius: 0.04, normal: [0, 0, 1] });
        await offset(ctx, { mode: 'push', faceIds: [[...mesh.faces.keys()][0]], distance: 0.1 });
        const model = paperModel(mesh, undefined, { scale: 0.5, flaps: false });
        expect(model.pages).toHaveLength(1);
        const drawing = paperPageDxf(model.pages[0]);
        const text = written(drawing);
        leave('paper-can', text, drawing);
        const back = await readDxf(text);
        if (!back.ok) throw new Error(back.error.message);
        const circles = back.drawing.entities.filter((e): e is Extract<DxfEntity, { kind: 'circle' }> => e.kind === 'circle');
        expect(circles).toHaveLength(2);
        for (const c of circles) { expect(c.layer).toBe('cut'); expect(c.radius).toBeCloseTo(20, 9); }
        // The wall's outline is straight lines; no polyline samples a curve.
        expect(back.drawing.entities.filter((e) => e.kind === 'polyline' && e.layer === 'cut')).toEqual([]);
        expect(back.drawing.layers.find((l) => l.name === 'cut')).toEqual({ name: 'cut', color: 1, lineType: 'Continuous' });
    });

    it('curved parts on paper: arcs, ellipses and splines, each ending where its edge does', async () => {
        const ellipse = new HalfEdgeMesh();
        await draw.ellipse(meshVerbContext(ellipse), { center: [0, 0, 0], axis: [0.05, 0.02, 0], secondRadius: 0.02, normal: [0, 0, 1] });
        const sheet = new HalfEdgeMesh();
        const c2 = meshVerbContext(sheet);
        await draw.line(c2, { points: [[0.1, 0, 0], [0, 0, 0], [0, 0.1, 0]] } as never);
        await draw.curve(c2, { controls: [[0, 0.1, 0], [0.05, 0.12, 0], [0.12, 0.05, 0], [0.1, 0, 0]] });
        const cone = new HalfEdgeMesh();
        const verts = [new Vector3(0, 0, 0.08), new Vector3(0.05, 0, 0)].map((p) => cone.addVertex(p));
        const axis = { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) };
        const { sideFaces } = revolveOpenProfile(cone, verts, axis, revolveStations(2 * Math.PI), 2 * Math.PI);
        exactRevolutionWalls(cone, sideFaces, axis, (2 * Math.PI) / revolveStations(2 * Math.PI));
        const strip = new HalfEdgeMesh();
        const k = 0.06;
        const rail: BezierCurve = { type: 'bezier-cubic', controls: [new Vector3(0, 0, 0), new Vector3(k, k, 0), new Vector3(2 * k, k, 0.5 * k), new Vector3(3 * k, 0, k)] };
        makeTangentDevelopableFace(strip, rail, [0.1, 0.6]) as Face;

        const seen = new Set<string>();
        for (const [name, mesh] of [['paper-ellipse', ellipse], ['paper-bezier', sheet], ['paper-cone', cone], ['paper-strip', strip]] as const) {
            const model = paperModel(mesh, undefined, { scale: 1, flaps: false });
            const page = model.pages[0];
            const drawing = paperPageDxf(page);
            const text = written(drawing);
            leave(name, text, drawing);
            const back = await readDxf(text);
            if (!back.ok) throw new Error(back.error.message);
            expect(back.drawing.entities.length).toBe(drawing.entities.length);
            // Each curved line's entity ends where its sampled points do.
            for (const l of page.lines.filter((x) => x.curve)) {
                const [e] = paperPageDxf({ ...page, lines: [l], texts: [] }).entities;
                seen.add(e.kind);
                if (e.kind === 'circle') continue;
                const ends = endsOf(e);
                const a = l.points[0], b = l.points[l.points.length - 1];
                const d = (p: readonly number[], q: readonly number[]) => Math.hypot(p[0] - q[0], p[1] - q[1]);
                // An arc or ellipse runs counterclockwise: its ends may be the line's either way round.
                expect(Math.min(Math.max(d(ends[0], a), d(ends[1], b)), Math.max(d(ends[0], b), d(ends[1], a)))).toBeLessThan(1e-9);
            }
        }
        expect([...seen].sort()).toEqual(['arc', 'ellipse', 'spline']);
    });

    it('a bulge is the arc of a quarter of its turn', async () => {
        const a = bulgeArc([1, 0], [0, 1], Math.tan(Math.PI / 8));
        expect(a.center[0]).toBeCloseTo(0, 12); expect(a.center[1]).toBeCloseTo(0, 12);
        expect(a.radius).toBeCloseTo(1, 12); expect(a.sweep).toBeCloseTo(Math.PI / 2, 12);
        // Negative: clockwise, the center on the other side.
        const b = bulgeArc([0, 0], [2, 0], -1);
        expect(b.center[0]).toBeCloseTo(1, 12); expect(b.center[1]).toBeCloseTo(0, 12); expect(b.sweep).toBeCloseTo(-Math.PI, 12);
    });

    it('reads blocks placed by INSERT, mirrored arcs, old polylines, and counts what it leaves out', async () => {
        const g = (pairs: (string | number)[]) => pairs.join('\n') + '\n';
        const file = g([
            0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$INSUNITS', 70, 1, 0, 'ENDSEC',
            0, 'SECTION', 2, 'BLOCKS',
            0, 'BLOCK', 8, '0', 2, 'RING', 70, 0, 10, 1, 20, 1,
            0, 'CIRCLE', 8, '0', 10, 1, 20, 1, 40, 2,
            0, 'LINE', 8, 'own', 10, 1, 20, 1, 11, 3, 21, 1,
            0, 'ENDBLK',
            0, 'BLOCK', 8, '0', 2, 'TWO', 70, 0, 10, 0, 20, 0,
            0, 'INSERT', 8, '0', 2, 'RING', 10, 0, 20, 0,
            0, 'INSERT', 8, '0', 2, 'RING', 10, 10, 20, 0, 41, -1,
            0, 'ENDBLK',
            0, 'ENDSEC',
            0, 'SECTION', 2, 'ENTITIES',
            // Scaled unevenly and turned a quarter: the circle is an ellipse 6 by 2.
            0, 'INSERT', 8, 'parts', 2, 'RING', 10, 100, 20, 0, 41, 3, 42, 1, 50, 90,
            // Nested, and one mirrored.
            0, 'INSERT', 8, 'nested', 2, 'TWO', 10, 0, 20, 50,
            // An arc in a downward object coordinate system: x mirrored.
            0, 'ARC', 8, 'm', 10, 5, 20, 0, 40, 1, 50, 0, 51, 90, 210, 0, 220, 0, 230, -1,
            0, 'POLYLINE', 8, 'old', 66, 1, 70, 1,
            0, 'VERTEX', 8, 'old', 10, 0, 20, 0, 42, 1,
            0, 'VERTEX', 8, 'old', 10, 2, 20, 0,
            0, 'SEQEND',
            0, 'HATCH', 8, 'x',
            0, '3DFACE', 8, 'x',
            0, 'ENDSEC', 0, 'EOF',
        ]);
        const r = await readDxf(file);
        if (!r.ok) throw new Error(r.error.message);
        expect(r.version).toBe('AC1009');
        expect(r.drawing.units).toBe('in');
        expect(leftOut(r)).toEqual({ HATCH: 1, '3DFACE': 1 });
        expect(r.ledger).toEqual(['HATCH', '3DFACE'].map((subject) => ({
            stage: 'adapter', effect: 'lost', subject, count: 1, reversible: 'from-source', detail: 'Present in the file, not read by this importer.',
        })));
        // Canceled before it starts: the promise rejects with the signal's reason, and progress closes the parse when it runs.
        const stop = new AbortController();
        stop.abort(new Error('stop'));
        await expect(readDxf(file, { signal: stop.signal })).rejects.toThrow('stop');
        const stages: string[] = [];
        await readDxf(file, { onProgress: (p) => stages.push(`${p.stage} ${p.done}/${p.total}`) });
        expect(stages.at(-1)).toBe('parse 1/1');
        const byLayer = (l: string) => r.drawing.entities.filter((e) => e.layer === l);

        const [ellipse, line] = byLayer('parts').concat(byLayer('own').slice(0, 1));
        expect(ellipse.kind).toBe('ellipse');
        if (ellipse.kind === 'ellipse') {
            // Base (1, 1) at (100, 0): the circle's center is the base, so it lands on the insertion point.
            expect(ellipse.center[0]).toBeCloseTo(100, 12); expect(ellipse.center[1]).toBeCloseTo(0, 12);
            expect(Math.hypot(...ellipse.majorAxis)).toBeCloseTo(6, 12);
            // The block's x (scaled 3) turned to +y.
            expect(Math.abs(ellipse.majorAxis[1])).toBeCloseTo(6, 12);
            expect(ellipse.ratio).toBeCloseTo(1 / 3, 12);
            expect(ellipse.endParam - ellipse.startParam).toBeCloseTo(2 * Math.PI, 12);
        }
        // An entity on its own layer keeps it; on layer 0 it takes the INSERT's.
        expect(line.kind).toBe('line');
        if (line.kind === 'line') {
            expect(line.from[0]).toBeCloseTo(100, 12); expect(line.to[0]).toBeCloseTo(100, 12); expect(line.to[1]).toBeCloseTo(6, 12);
        }
        const nested = byLayer('nested');
        expect(nested.map((e) => e.kind)).toEqual(['circle', 'circle']);
        if (nested[0].kind === 'circle' && nested[1].kind === 'circle') {
            expect(nested[0].center).toEqual([0, 50]);
            // Mirrored in x about its insertion point (10, 50): the block's (1, 1) base, so the circle sits at the point.
            expect(nested[1].center).toEqual([10, 50]);
            expect(nested[1].radius).toBe(2);
        }
        const [m] = byLayer('m');
        expect(m.kind).toBe('arc');
        if (m.kind === 'arc') {
            // Center (5, 0) in the downward system is (−5, 0); the quarter from 0° to 90° there runs from 90° to 180° here.
            expect(m.center).toEqual([-5, 0]);
            expect(m.startDegrees).toBeCloseTo(90, 10); expect(m.endDegrees).toBeCloseTo(180, 10);
        }
        expect(byLayer('old')).toEqual([{ kind: 'polyline', layer: 'old', points: [[0, 0], [2, 0]], bulges: [1, 0], closed: true }]);
    });

    // Found by the corpus's dxf suite (test-models/corpus/dxf).
    it('reads every ENTITIES section, stops at EOF, and leaves out lines of no length', async () => {
        const g = (pairs: (string | number)[]) => pairs.join('\n') + '\n';
        const file = g([
            0, 'SECTION', 2, 'ENTITIES', 0, 'LINE', 8, 'a', 10, 0, 20, 0, 11, 1, 21, 0, 0, 'ENDSEC',
            0, 'SECTION', 2, 'ENTITIES', 0, 'LINE', 8, 'b', 10, 0, 20, 0, 11, 0, 21, 1,
            0, 'LINE', 8, 'c', 10, 5, 20, 5, 11, 5, 21, 5, 0, 'ENDSEC',
            0, 'EOF',
        ]) + 'what a program left after the end\n';
        const r = await readDxf(file);
        if (!r.ok) throw new Error(r.error.message);
        expect(r.drawing.entities.map((e) => e.layer)).toEqual(['a', 'b']);
        expect(leftOut(r)).toEqual({ 'LINE (no length)': 1 });
    });

    it('leaves out an entity holding a number that is not finite, never reading it as 0', async () => {
        const g = (pairs: (string | number)[]) => pairs.join('\n') + '\n';
        const file = g([
            0, 'SECTION', 2, 'BLOCKS', 0, 'BLOCK', 2, 'B', 10, 'nan', 20, 0, 0, 'LINE', 8, '0', 10, 0, 20, 0, 11, 1, 21, 0, 0, 'ENDBLK', 0, 'ENDSEC',
            0, 'SECTION', 2, 'ENTITIES',
            0, 'LINE', 8, 'a', 10, 0, 20, 0, 11, 1, 21, 0,
            0, 'LINE', 8, 'b', 10, 0, 20, 0, 11, '1e999', 21, 1,
            0, 'CIRCLE', 8, 'c', 10, 0, 20, 0, 40, 'NaN',
            0, 'LWPOLYLINE', 8, 'd', 90, 2, 10, 0, 20, 0, 10, 'inf', 20, 1,
            0, 'POLYLINE', 8, 'e', 70, 0, 0, 'VERTEX', 10, 0, 20, 0, 0, 'VERTEX', 10, '-1e400', 20, 1, 0, 'SEQEND',
            0, 'INSERT', 8, 'f', 2, 'B', 10, 0, 20, 0,
            0, 'ENDSEC', 0, 'EOF',
        ]);
        const r = await readDxf(file);
        if (!r.ok) throw new Error(r.error.message);
        expect(r.drawing.entities.map((e) => e.layer)).toEqual(['a']);
        expect(leftOut(r)).toEqual({
            'LINE (a number that is not finite)': 1,
            'CIRCLE (a number that is not finite)': 1,
            'LWPOLYLINE (a number that is not finite)': 1,
            'POLYLINE (a number that is not finite)': 1,
            'INSERT (no such block)': 1,
        });
    });

    it('reads binary DXF, with one-byte (R12) and two-byte (R13 on) group codes', async () => {
        const pairs: [number, string | number][] = [
            [0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1024'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC'],
            [0, 'SECTION'], [2, 'ENTITIES'],
            [0, 'LINE'], [8, 'wäll'], [10, 0.1], [20, 0.2], [11, 3.75], [21, -1 / 3],
            [0, 'CIRCLE'], [8, 'wäll'], [10, 2], [20, 2], [40, 0.5],
            [0, 'ENDSEC'], [0, 'EOF'],
        ];
        const ascii = pairs.flat().join('\n') + '\n';
        const binary = (twoByte: boolean) => {
            const out: number[] = [...'AutoCAD Binary DXF\r\n\x1a\0'].map((c) => c.charCodeAt(0));
            for (const [code, value] of pairs) {
                out.push(code & 255);
                if (twoByte) out.push(code >> 8);
                if (typeof value === 'string') out.push(...new TextEncoder().encode(value), 0);
                else if (code >= 60 && code <= 79) out.push(value & 255, value >> 8);
                else out.push(...new Uint8Array(new Float64Array([value]).buffer));
            }
            return new Uint8Array(out);
        };
        const text = await readDxf(ascii);
        if (!text.ok) throw new Error(text.error.message);
        for (const twoByte of [false, true]) {
            const bytes = binary(twoByte);
            const r = await readDxf(bytes);
            if (!r.ok) throw new Error(r.error.message);
            expect(r.drawing).toEqual(text.drawing);
            expect(r.drawing.units).toBe('mm');
            const cut = await readDxf(bytes.subarray(0, bytes.length - 2));
            expect(cut.ok ? '' : cut.error.message).toContain('ends inside a value');
        }
    });

    it('reads MTEXT as plain text, and writes text of several lines as MTEXT', async () => {
        const g = (pairs: (string | number)[]) => pairs.join('\n') + '\n';
        const file = g([
            0, 'SECTION', 2, 'ENTITIES',
            0, 'MTEXT', 8, '0', 10, 0, 20, 0, 40, 2.5,
            3, '{\\fTimes New Roman|b0|i0;HEAD}\\P\\pi0;Left \\{braced\\} 1\\S1^2;',
            1, '\\Pa\\~b \\\\ \\H0.7x;\\Lsmall\\l',
            0, 'ENDSEC', 0, 'EOF',
        ]);
        const r = await readDxf(file);
        if (!r.ok) throw new Error(r.error.message);
        const [t] = r.drawing.entities;
        expect(t.kind === 'text' && t.text).toBe('HEAD\nLeft {braced} 11/2\na b \\ small');
        const several: DxfDrawing = { units: 'mm', layers: [], entities: [{ kind: 'text', layer: '0', at: [3, 4], height: 2.5, degrees: 30, text: `two {lines} \\\n90° ${'long '.repeat(80)}` }] };
        const mtextFile = written(several);
        expect(mtextFile).toMatch(/\r\nMTEXT\r\n/);
        leave('mtext', mtextFile, several);
        const back = await readDxf(mtextFile);
        if (!back.ok) throw new Error(back.error.message);
        const [u] = back.drawing.entities;
        expect(u.kind === 'text' && u.text).toBe(several.entities[0].kind === 'text' && several.entities[0].text);
        expect(u.kind === 'text' && u.degrees).toBeCloseTo(30, 9);
    });

    it('reads text escapes left to right, and writes a backslash that looks like one as an escape', async () => {
        // Found by the DXF round-trip property (tests/core/tests/fuzz/format-round-trip): `%%%d` was read as `%°`,
        // a typed `\U+0041` came back as `A`, and in MTEXT an escaped `\\U+0041` cut the rest of the text off.
        for (const text of ['50%done', '%%d', '%%%d', 'a\\U+0041b', 'two\nlines \\U+0041 %%d {x}']) {
            const r = await readDxf(written({ units: 'mm', layers: [], entities: [{ kind: 'text', layer: '0', at: [0, 0], height: 1, degrees: 0, text }] }));
            if (!r.ok) throw new Error(r.error.message);
            const [t] = r.drawing.entities;
            expect(t.kind === 'text' && t.text).toBe(text);
        }
    });

    it('refuses what is not a text DXF file, with a sentence', async () => {
        const binary = await readDxf('AutoCAD Binary DXF\r\n\x1a\0');
        expect(binary.ok).toBe(false);
        if (!binary.ok) expect(binary.error.message).toMatch(/binary/);
        const notDxf = await readDxf('hello\nworld\n');
        expect(notDxf.ok).toBe(false);
    });
});

describe('kernel-dxf: drawn into a model', () => {
    it('splits a cubic spline into its Bézier pieces by knot insertion', async () => {
        // A uniform clamped cubic of 5 controls: two pieces that meet smoothly.
        const pieces = bezierPieces(3, [0, 0, 0, 0, 1, 2, 2, 2, 2], [[0, 0], [1, 2], [2, 0], [3, 2], [4, 0]]);
        expect(pieces).toHaveLength(2);
        expect(pieces[0][0]).toEqual([0, 0]);
        expect(pieces[1][3]).toEqual([4, 0]);
        expect(pieces[0][3]).toEqual(pieces[1][0]);
        // The pieces trace the spline: each against the Cox–de Boor basis at its own knot span.
        const U = [0, 0, 0, 0, 1, 2, 2, 2, 2], P = [[0, 0], [1, 2], [2, 0], [3, 2], [4, 0]];
        const N = (i: number, p: number, u: number): number => {
            if (p === 0) return (U[i] <= u && u < U[i + 1]) || (u === 2 && U[i + 1] === 2 && U[i] < 2) ? 1 : 0;
            const a = U[i + p] > U[i] ? ((u - U[i]) / (U[i + p] - U[i])) * N(i, p - 1, u) : 0;
            const b = U[i + p + 1] > U[i + 1] ? ((U[i + p + 1] - u) / (U[i + p + 1] - U[i + 1])) * N(i + 1, p - 1, u) : 0;
            return a + b;
        };
        const bez = (c: readonly (readonly number[])[], t: number) => {
            const w = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3];
            return [0, 1].map((j) => w.reduce((s2, wi, i) => s2 + wi * c[i][j], 0));
        };
        for (let k2 = 0; k2 <= 20; k2++) {
            const u = (2 * k2) / 20;
            const want = [0, 1].map((j) => P.reduce((s2, q, i) => s2 + N(i, 3, u) * q[j], 0));
            const piece = u < 1 ? 0 : 1, t = u - piece;
            const got = bez(pieces[piece], t);
            expect(Math.hypot(got[0] - want[0], got[1] - want[1])).toBeLessThan(1e-12);
        }
    });

    it('a laser-cut outline read from DXF becomes a face with a round hole, a slot of arcs and a curved edge', async () => {
        // A plate 100 × 60 mm whose top edge is a spline, a 10 mm hole, and a slot drawn as a polyline with bulges.
        const plate: DxfDrawing = {
            units: 'mm', layers: [{ name: 'cut', color: 1 }],
            entities: [
                { kind: 'polyline', layer: 'cut', points: [[0, 60], [0, 0], [100, 0], [100, 60]], closed: false },
                { kind: 'spline', layer: 'cut', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controls: [[100, 60], [70, 80], [30, 40], [0, 60]] },
                { kind: 'circle', layer: 'cut', center: [25, 25], radius: 5 },
                { kind: 'polyline', layer: 'cut', points: [[60, 20], [80, 20], [80, 30], [60, 30]], bulges: [0, 1, 0, 1], closed: true },
            ],
        };
        const read = await readDxf(written(plate));
        if (!read.ok) throw new Error(read.error.message);
        const mesh = new HalfEdgeMesh();
        const r = await drawDxf(meshVerbContext(mesh), read.drawing);
        expect(r.refusals).toEqual([]);
        expect(r.notDrawn).toEqual({});
        expect(r.drawnCount).toBe(4);
        // The plate, the hole's disc and the slot's face; the plate has the two as holes.
        expect(mesh.faces.size).toBe(3);
        const plateFace = [...mesh.faces.values()].sort((a, b) => b.innerLoops.length - a.innerLoops.length)[0];
        expect(plateFace.innerLoops.length).toBe(2);
        // In meters: the plate spans 0.1 across.
        const xs = [...mesh.vertices.values()].map((v) => v.position.x);
        expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(0.1, 12);
    });

    it('draws a spline with repeated control points and a piece that closes on itself', async () => {
        // Clamped cubic: a control point repeated four times makes a piece that is one point.
        const same = drawableCubics([[[0, 0], [0, 0], [0, 0], [0, 0]], [[0, 0], [1, 0], [2, 1], [3, 1]], [[3, 1], [5, 3], [1, 3], [3, 1]]]);
        expect(same.length).toBe(3);
        expect(same[0]).toEqual([[0, 0], [1, 0], [2, 1], [3, 1]]);
        expect(same[1][0]).toEqual([3, 1]); expect(same[2][3]).toEqual([3, 1]);
        expect(same[1][3]).toEqual(same[2][0]);
        const mesh = new HalfEdgeMesh();
        const r = await drawDxf(meshVerbContext(mesh), {
            units: 'mm', layers: [], entities: [
                { kind: 'spline', layer: '0', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2], controls: [[0, 0], [0, 0], [0, 0], [0, 0], [10, 0], [20, 10], [30, 10]] },
            ],
        });
        expect(r.refusals).toEqual([]);
        expect(r.drawnCount).toBe(1);
    });

    it('draws polylines a tenth of a millimeter apart in an empty model', async () => {
        // A part 10 mm across with corners 0.1 mm apart: before, the drawing weld (0.1 mm in an empty model) took them as one.
        const mesh = new HalfEdgeMesh();
        const r = await drawDxf(meshVerbContext(mesh), {
            units: 'mm', layers: [], entities: [
                { kind: 'polyline', layer: '0', closed: true, points: [[-0.9534, 8.5923], [-1.3986, 8.5923], [-1.4353, 8.6850], [-0.9418, 11.0942], [-0.8671, 11.1869], [-0.8303, 11.0942], [-1.3048, 8.7775], [-0.9155, 8.7775], [-0.8788, 8.6849]] },
            ],
        });
        expect(r.refusals).toEqual([]);
        expect(mesh.faces.size).toBe(1);
        expect(mesh.vertices.size).toBe(9);
    });

    it('draws a closed polyline whose file repeats its first point at the end', async () => {
        const mesh = new HalfEdgeMesh();
        const r = await drawDxf(meshVerbContext(mesh), {
            units: 'mm', layers: [], entities: [{ kind: 'polyline', layer: '0', closed: true, points: [[0, 0], [10, 0], [10, 5], [0, 5], [0, 0], [0, 0]] }],
        });
        expect(r.refusals).toEqual([]);
        expect(mesh.faces.size).toBe(1);
    });

    // Found by the corpus's dxf suite (librecad kinetics/kin45): lines and
    // arcs drawn one by one, where a line is drawn across a half disc a
    // circle and a line made, from a corner whose loose lines fork, one of
    // them leaving the half disc across its arc to a drawing beside it.
    // The chord was refused, and the arc that followed with it.
    it('draws a joint symbol of crossing lines, a circle and arcs, entity by entity, refusing none', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const entities: DxfEntity[] = [
            { kind: 'line', layer: '0', from: [-2, 5], to: [21, 5] },
            { kind: 'line', layer: '0', from: [5, 12], to: [5, -2] },
            { kind: 'line', layer: '0', from: [13, 13], to: [13, -3] },
            { kind: 'line', layer: '0', from: [0, 10], to: [8, 2] },
            { kind: 'line', layer: '0', from: [0, 0], to: [8, 8] },
            { kind: 'circle', layer: '0', center: [13, 5], radius: 5.75 },
            { kind: 'arc', layer: '0', center: [5, -3], radius: 4, startDegrees: 45, endDegrees: 90 },
            { kind: 'arc', layer: '0', center: [9, 1], radius: 1.66, startDegrees: 45, endDegrees: 225 },
            { kind: 'arc', layer: '0', center: [13, 5], radius: 4, startDegrees: 180, endDegrees: 225 },
            { kind: 'arc', layer: '0', center: [5, 13], radius: 4, startDegrees: 270, endDegrees: 315 },
            { kind: 'arc', layer: '0', center: [9, 9], radius: 1.66, startDegrees: 135, endDegrees: 315 },
            { kind: 'arc', layer: '0', center: [13, 5], radius: 4, startDegrees: 135, endDegrees: 180 },
            { kind: 'arc', layer: '0', center: [5, -3], radius: 4, startDegrees: 90, endDegrees: 135 },
            { kind: 'arc', layer: '0', center: [1, 1], radius: 1.66, startDegrees: 315, endDegrees: 135 },
            { kind: 'arc', layer: '0', center: [-3, 5], radius: 4, startDegrees: 315, endDegrees: 0 },
            { kind: 'arc', layer: '0', center: [5, 13], radius: 4, startDegrees: 225, endDegrees: 270 },
            { kind: 'arc', layer: '0', center: [1, 9], radius: 1.66, startDegrees: 225, endDegrees: 45 },
            { kind: 'arc', layer: '0', center: [-3, 5], radius: 4, startDegrees: 0, endDegrees: 45 },
        ];
        const refusals: string[] = [];
        for (const e of entities) {
            const r = await drawDxf(ctx, { units: 'unitless', layers: [], entities: [e] });
            refusals.push(...r.refusals.map((f) => f.message));
        }
        expect(refusals).toEqual([]);
        expect(validate(mesh).problems).toEqual([]);
    }, 60_000);

    it('counts what it cannot draw exactly', async () => {
        const mesh = new HalfEdgeMesh();
        const r = await drawDxf(meshVerbContext(mesh), {
            units: 'mm', layers: [], entities: [
                { kind: 'ellipse', layer: '0', center: [0, 0], majorAxis: [10, 0], ratio: 0.5, startParam: 0, endParam: 1 },
                { kind: 'spline', layer: '0', degree: 2, knots: [0, 0, 0, 1, 1, 1], controls: [[0, 0], [1, 1], [2, 0]], weights: [1, 0.5, 1] },
                { kind: 'text', layer: '0', at: [0, 0], height: 1, degrees: 0, text: 'x' },
            ],
        });
        expect(r.notDrawn).toEqual({ 'elliptic arc': 1, 'spline (rational or above degree 3)': 1 });
        expect(r.drawnCount).toBe(0);
        expect(r.drawnCount).toBe(0);
    });
});

describe('kernel-dxf: a view drawing', () => {
    it('writes a view as a page: its layers, and a cylinder\'s rim as an ellipse', async () => {
        const mesh = new HalfEdgeMesh();
        const made = await draw.cuboid(meshVerbContext(mesh), { base: { kind: 'sector', center: [0, 0, 0], rim: [1, 0, 0], normal: [0, 0, 1], sweepDegrees: 360 }, height: 2 });
        expect(made.ok).toBe(true);
        const dxf = paperPageDxf(viewDrawing(mesh, { direction: [-1, 1, -0.8], hidden: 'dashed' }));
        expect(dxf.layers.map((l) => l.name).sort()).toEqual(['hidden', 'silhouette', 'visible']);
        expect(dxf.entities.some((e) => e.kind === 'ellipse' && e.layer === 'visible')).toBe(true);
        expect(dxf.entities.filter((e) => e.layer === 'silhouette').every((e) => e.kind === 'line')).toBe(true);
        expect(written(dxf)).toContain('hidden');
    });
});

describe('kernel-dxf: layers chosen by the caller', () => {
    /** A box's paper model: cut, folds, flaps, part and seam numbers. */
    async function boxPage() {
        const mesh = new HalfEdgeMesh();
        const made = await draw.cuboid(meshVerbContext(mesh), { base: { kind: 'rectangle', corners: [[0, 0, 0], [0.06, 0, 0], [0.06, 0.04, 0], [0, 0.04, 0]] }, height: 0.03 });
        expect(made.ok).toBe(true);
        const model = paperModel(mesh, undefined, { scale: 1 });
        return model.pages[0];
    }

    it('keeps today\'s layers when no layers are given', async () => {
        const page = await boxPage();
        const d = paperPageDxf(page);
        expect(d.entities.filter((e) => e.kind === 'text').every((e) => e.layer === 'text')).toBe(true);
        expect(d.entities.filter((e) => e.kind !== 'text').map((e) => e.layer).sort()).toEqual(page.lines.filter((l) => !l.fill).flatMap((l) => (l.curve?.kind === 'bezier' ? [] : [l.layer])).sort());
    });

    it('puts part numbers and seam numbers on layers of their own', async () => {
        const page = await boxPage();
        const kinds = new Set(page.texts.map((t) => t.kind));
        expect(kinds.has('part') && kinds.has('edge-id')).toBe(true);
        const d = paperPageDxf(page, { layers: PAGE_DXF_TEXT_BY_KIND });
        const texts = d.entities.filter((e): e is Extract<DxfEntity, { kind: 'text' }> => e.kind === 'text');
        expect(texts).toHaveLength(page.texts.length);
        texts.forEach((e, i) => expect(e.layer).toBe(`text-${page.texts[i].kind}`));
        // The page's own layers keep their look; the new ones are listed, after them.
        expect(d.layers.find((l) => l.name === 'cut')).toEqual({ name: 'cut', color: 1, lineType: 'Continuous' });
        expect(d.layers.map((l) => l.name)).toContain('text-edge-id');
        expect(d.layers.map((l) => l.name)).not.toContain('text');
    });

    it('maps lines to a cutter\'s tool layers, with weights, a layer that does not plot, and lines left out', async () => {
        const page = await boxPage();
        const crease = { name: 'CREASE', color: 3, lineWeight: 0.3 };
        const d = paperPageDxf(page, {
            layers: {
                line: (l) => (l.layer === 'cut' ? { name: 'CUT', color: 1, lineWeight: 0.1 } : l.layer === 'guide' ? null : l.flap ? { name: 'FLAP', color: 4, plot: false } : crease),
                text: (t) => (t.kind === 'edge-id' ? 'SEAM' : null),
            },
        });
        const layerOf = new Set(d.entities.map((e) => e.layer));
        expect([...layerOf].every((n) => ['CUT', 'CREASE', 'FLAP', 'SEAM'].includes(n))).toBe(true);
        expect(d.entities.filter((e) => e.kind === 'text')).toHaveLength(page.texts.filter((t) => t.kind === 'edge-id').length);
        expect(page.lines.some((l) => l.flap)).toBe(true);
        expect(layerOf.has('FLAP')).toBe(true);
        const back = await readDxf(written(d));
        if (!back.ok) throw new Error(back.error.message);
        expect(back.drawing.layers.find((l) => l.name === 'CUT')).toMatchObject({ color: 1, lineWeight: 0.09 });
        expect(back.drawing.layers.find((l) => l.name === 'CREASE')).toMatchObject({ color: 3, lineWeight: 0.3 });
        expect(back.drawing.layers.find((l) => l.name === 'FLAP')).toMatchObject({ plot: false });
        expect(back.drawing.layers.find((l) => l.name === 'SEAM')).toEqual({ name: 'SEAM', color: 7, lineType: 'Continuous' });
    });

    it('refuses one layer given two looks', async () => {
        const page = await boxPage();
        let n = 0;
        expect(() => paperPageDxf(page, { layers: { line: () => ({ name: 'ALL', color: (n++ % 2) + 1 }) } })).toThrow(/two different looks/);
    });

    it('writes a view on a drafting standard\'s layer names and weights', async () => {
        const mesh = new HalfEdgeMesh();
        const made = await draw.cuboid(meshVerbContext(mesh), { base: { kind: 'sector', center: [0, 0, 0], rim: [1, 0, 0], normal: [0, 0, 1], sweepDegrees: 360 }, height: 2 });
        expect(made.ok).toBe(true);
        const names = { visible: { name: 'A-DETL-OTLN', color: 7, lineWeight: 0.5 }, silhouette: { name: 'A-DETL-OTLN', color: 7, lineWeight: 0.5 }, hidden: { name: 'A-DETL-HIDN', color: 8, lineType: 'DASHED' as const, lineWeight: 0.18 } };
        const d = paperPageDxf(viewDrawing(mesh, { direction: [-1, 1, -0.8], hidden: 'dashed' }), { layers: { line: (l) => names[l.layer as keyof typeof names] ?? l.layer } });
        expect(d.layers.map((l) => l.name).sort()).toEqual(['A-DETL-HIDN', 'A-DETL-OTLN']);
        expect(d.entities.some((e) => e.kind === 'ellipse' && e.layer === 'A-DETL-OTLN')).toBe(true);
        const back = await readDxf(written(d));
        if (!back.ok) throw new Error(back.error.message);
        expect(back.drawing.layers.find((l) => l.name === 'A-DETL-HIDN')).toEqual({ name: 'A-DETL-HIDN', color: 8, lineType: 'DASHED', lineWeight: 0.18 });
    });
});

describe('kernel-dxf: line weights and layers that do not plot', () => {
    it('writes the nearest standard weight and reads it back; refuses a weight below zero', async () => {
        const d: DxfDrawing = { units: 'mm', layers: [{ name: 'a', lineWeight: 0.27 }, { name: 'b', lineWeight: 0 }, { name: 'c', plot: false }], entities: [{ kind: 'line', layer: 'a', from: [0, 0], to: [1, 0] }] };
        const back = await readDxf(written(d));
        if (!back.ok) throw new Error(back.error.message);
        expect(back.drawing.layers.find((l) => l.name === 'a')).toEqual({ name: 'a', color: 7, lineType: 'Continuous', lineWeight: 0.25 });
        expect(back.drawing.layers.find((l) => l.name === 'b')).toEqual({ name: 'b', color: 7, lineType: 'Continuous', lineWeight: 0 });
        expect(back.drawing.layers.find((l) => l.name === 'c')).toEqual({ name: 'c', color: 7, lineType: 'Continuous', plot: false });
        const refused = writeDxf({ ...d, layers: [{ name: 'a', lineWeight: -1 }] });
        expect(refused.ok).toBe(false);
        if (!refused.ok) expect(refused.error).toEqual({ code: 'unwritable', message: 'The layer a has a line weight of -1; a line weight is millimeters, 0 or more.', kind: 'geometry' });
    });

    it('says in its ledger what moved to a standard weight and what the file could not hold', () => {
        const w = writeDxf({
            units: 'in', layers: [{ name: 'a', lineWeight: 0.27 }, { name: 'b', lineWeight: 0.25 }],
            entities: [{ kind: 'text', layer: 'a', at: [0, 0], height: 1, degrees: 0, text: 'fold \u{1F4D0} here' }, { kind: 'text', layer: 'b', at: [0, 2], height: 1, degrees: 0, text: 'cut' }],
        });
        if (!w.ok) throw new Error(w.error.message);
        expect(w.ledger.map((e) => [e.stage, e.effect, e.subject, e.count])).toEqual([
            ['write', 'changed', 'line weights', 1],
            ['write', 'lost', 'texts', 1],
            ['write', 'kept', 'units', undefined],
        ]);
        expect(w.ledger[2].detail).toBe('Lengths are written in inches.');
        const plain = writeDxf({ units: 'unitless', layers: [], entities: [] });
        expect(plain.ok && plain.ledger.map((e) => e.detail)).toEqual(['Lengths are written with no unit; the program that reads the file chooses one.']);
    });

    it('refuses a number a DXF file cannot hold, and a layer name DXF does not allow', () => {
        const nan = writeDxf({ units: 'mm', layers: [], entities: [{ kind: 'line', layer: '0', from: [0, 0], to: [Number.NaN, 0] }] });
        expect(nan.ok === false && nan.error.message).toBe('The drawing has a value of NaN where a number belongs; a DXF file holds only finite numbers.');
        const bad = writeDxf({ units: 'mm', layers: [{ name: 'a/b' }], entities: [] });
        expect(bad.ok === false && bad.error.message).toBe('"a/b" cannot name a DXF layer: a layer name is 1 to 255 characters, none of them < > / \\ " : ; ? * | = or `.');
    });
});

describe('kernel-dxf — what blocks place is bounded', () => {
    const g = (pairs: (string | number)[]) => pairs.join('\n') + '\n';
    const line = (x: number): (string | number)[] => [0, 'LINE', 8, '0', 10, x, 20, 0, 11, x + 1, 21, 0];
    /** A drawing whose blocks are `blocks` (name, then its entities) and whose model space is `entities`. */
    const drawing = (blocks: [string, (string | number)[]][], entities: (string | number)[]) => g([
        0, 'SECTION', 2, 'BLOCKS',
        ...blocks.flatMap(([name, body]) => [0, 'BLOCK', 8, '0', 2, name, 70, 0, 10, 0, 20, 0, ...body, 0, 'ENDBLK']),
        0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES', ...entities, 0, 'ENDSEC', 0, 'EOF',
    ]);
    const insert = (name: string, cols = 1, rows = 1): (string | number)[] => [0, 'INSERT', 8, '0', 2, name, 10, 0, 20, 0, 70, cols, 71, rows, 44, 2, 45, 2];

    it('reads a block of many entities, and a large array of a block, in full', async () => {
        // Past the length a spread into `push` takes on Node's default stack.
        const many = Array.from({ length: 200_000 }, (_, i) => line(i)).flat();
        const once = await readDxf(drawing([['MANY', many]], insert('MANY')));
        expect(once.ok && once.drawing.entities.length).toBe(200_000);
        const grid = await readDxf(drawing([['ONE', line(0)]], insert('ONE', 400, 400)));
        expect(grid.ok && grid.drawing.entities.length).toBe(160_000);
    }, 60_000);

    it('refuses a drawing whose blocks would place more than two million copies and entities', async () => {
        const refusal = "The drawing's blocks place more than 2,000,000 copies and entities, repeated or nested.";
        const array = await readDxf(drawing([['ONE', line(0)]], insert('ONE', 1_000_000, 1_000_000)));
        expect(array.ok === false && array.error.code).toBe('unreadable');
        expect(array.ok === false && array.error.message).toBe(refusal);
        // Six levels of ten copies each: a million lines, 3.2 million placed in all.
        const levels: [string, (string | number)[]][] = [['L0', line(0)]];
        for (let i = 1; i <= 6; i++) levels.push([`L${i}`, Array.from({ length: 10 }, () => insert(`L${i - 1}`)).flat()]);
        const nested = await readDxf(drawing(levels, insert('L6')));
        expect(nested.ok === false && nested.error.message).toBe(refusal);
        // The count is of what blocks place: the same many entities outside a block read.
        const loose = await readDxf(drawing([], Array.from({ length: 50_000 }, (_, i) => line(i)).flat()));
        expect(loose.ok && loose.drawing.entities.length).toBe(50_000);
    }, 60_000);

    it('leaves out an entity with a coordinate past 1e12, and counts it', async () => {
        const r = await readDxf(drawing([], [...line(0), 0, 'LINE', 8, '0', 10, 0, 20, 1e308, 11, 1, 21, 0]));
        expect(r.ok && r.drawing.entities.length).toBe(1);
        expect(r.ok && leftOut(r)).toEqual({ 'LINE (a number past 1e12)': 1 });
    });

    it('writes a drawing of many entities', async () => {
        const entities: DxfEntity[] = Array.from({ length: 50_000 }, (_, i) => ({ kind: 'line' as const, layer: '0', from: [i, 0] as const, to: [i + 1, 0] as const }));
        const back = await readDxf(written({ units: 'mm', layers: [], entities }));
        expect(back.ok && back.drawing.entities.length).toBe(50_000);
    }, 60_000);
});
