import { describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { EditLaneNotLoaded } from './EditLane';
import { MODEL_DOCUMENT_FORMAT, MODEL_FORMAT_VERSION, loadMesh, saveMesh } from './MeshDocument';

function cube(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 1) });
    return mesh;
}

describe('ModelDocument', () => {
    it('round-trips through JSON text with every id kept', () => {
        const mesh = cube();
        const text = JSON.stringify(saveMesh(mesh));
        const doc = JSON.parse(text);
        expect(doc.format).toBe(MODEL_DOCUMENT_FORMAT);
        expect(doc.formatVersion).toBe(MODEL_FORMAT_VERSION);
        const loaded = loadMesh(doc);
        if (!loaded.ok) throw new Error(loaded.error.message);
        expect(new Set(loaded.mesh.faces.keys())).toEqual(new Set(mesh.faces.keys()));
        expect(new Set(loaded.mesh.halfEdges.keys())).toEqual(new Set(mesh.halfEdges.keys()));
        expect(new Set(loaded.mesh.vertices.keys())).toEqual(new Set(mesh.vertices.keys()));
        expect(JSON.stringify(saveMesh(loaded.mesh))).toBe(text);
    });

    it('reads a bare toJSON() payload, as a modeler document stores it', () => {
        const mesh = cube();
        const loaded = loadMesh(mesh.toJSON());
        expect(loaded.ok && loaded.mesh.faces.size).toBe(6);
    });

    it('refuses what it cannot read, without throwing', () => {
        const code = (x: unknown) => { const r = loadMesh(x); return r.ok ? 'ok' : r.error.code; };
        expect(code(null)).toBe('not-a-mesh');
        expect(code({ vertices: [] })).toBe('not-a-mesh');
        expect(code({ format: 'something-else', formatVersion: MODEL_FORMAT_VERSION, mesh: cube().toJSON() })).toBe('not-a-mesh');
        expect(code({ ...saveMesh(cube()), formatVersion: '2999-01-01' })).toBe('newer-format');
        const broken = cube().toJSON();
        broken.vertices = broken.vertices.slice(1);
        expect(code(broken)).toBe('unreadable');
    });
});

describe('loadMesh before the edit lane has loaded', () => {
    it('throws EditLaneNotLoaded, as docs/kernel/LOADING.md says, rather than calling the document unreadable', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const doc = saveMesh(mesh);
        const spy = vi.spyOn(HalfEdgeMesh.prototype, 'fromJSON').mockImplementation(() => { throw new EditLaneNotLoaded(); });
        try {
            expect(() => loadMesh(doc)).toThrow(EditLaneNotLoaded);
        } finally {
            spy.mockRestore();
        }
        expect(loadMesh(doc).ok).toBe(true);
    });
});

describe('loadMesh refuses records that do not join up, before reading them', () => {
    const saved = () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        return JSON.parse(JSON.stringify(saveMesh(m))) as { mesh: { vertices: Array<Record<string, unknown>>; halfEdges: Array<Record<string, unknown>>; faces: Array<Record<string, unknown>> } };
    };
    const refusal = (doc: unknown) => {
        const r = loadMesh(doc);
        return r.ok ? 'loaded' : r.error.code;
    };

    it('loads a sound document', () => {
        expect(refusal(saved())).toBe('loaded');
    });

    it('refuses two records of one kind with one id, even when they agree', () => {
        for (const table of ['vertices', 'halfEdges', 'faces'] as const) {
            const doc = saved();
            doc.mesh[table].push(structuredClone(doc.mesh[table][0]));
            expect(refusal(doc)).toBe('unreadable');
        }
        const moved = saved();
        moved.mesh.vertices.push({ ...structuredClone(moved.mesh.vertices[0]), position: [5, 5, 5] });
        expect(refusal(moved)).toBe('unreadable');
    });

    it('refuses a reference to a record the document does not hold', () => {
        const cases: Array<(d: ReturnType<typeof saved>) => void> = [
            (d) => { d.mesh.halfEdges[0].twin = 'nowhere'; },
            (d) => { d.mesh.halfEdges[0].next = 'nowhere'; },
            (d) => { d.mesh.halfEdges[0].prev = 'nowhere'; },
            (d) => { d.mesh.halfEdges[0].face = 'nowhere'; },
            (d) => { d.mesh.halfEdges[0].rotationNext = 'nowhere'; },
            (d) => { d.mesh.vertices[0].halfEdge = 'nowhere'; },
            (d) => { d.mesh.faces[0].outerLoop = 'nowhere'; },
            (d) => { d.mesh.faces[0].innerLoops = ['nowhere']; },
        ];
        for (const edit of cases) {
            const doc = saved();
            edit(doc);
            expect(refusal(doc)).toBe('unreadable');
        }
    });

    it('refuses a reference that is not an id', () => {
        for (const ref of [7, { id: 'x' }, ['x'], true]) {
            const doc = saved();
            doc.mesh.halfEdges[0].twin = ref;
            expect(refusal(doc)).toBe('unreadable');
        }
    });

    it('refuses a position that is not three plain numbers', () => {
        for (const bad of ['1', null, { v: 1 }, [1], [[[1]]]]) {
            const doc = saved();
            doc.mesh.vertices[0].position = [0, bad, 0];
            expect(refusal(doc)).toBe('unreadable');
        }
    });

    it('still reads an absent or null reference as none', () => {
        const doc = saved();
        delete doc.mesh.halfEdges[0].rotationNext;
        doc.mesh.faces[0].innerLoops = [];
        expect(refusal(doc)).toBe('loaded');
    });
});

describe('loadMesh refuses stored geometry whose numbers would make drawing or measuring it unbounded', () => {
    const arc = (over: Record<string, unknown> = {}) => ({
        type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 1, startAngle: 0, sweepAngle: Math.PI / 2, refAxis: [1, 0, 0], ...over,
    });
    /** A cube's document with `over` written into one half-edge's arc. */
    const withArc = (over: Record<string, unknown> = {}, drop?: string) => {
        const doc = cube().toJSON() as unknown as { halfEdges: Array<Record<string, unknown>>; faces: Array<Record<string, unknown>> };
        const curve: Record<string, unknown> = arc(over);
        if (drop) delete curve[drop];
        doc.halfEdges[0].curve = curve;
        return { doc, edge: String(doc.halfEdges[0].id) };
    };
    const message = (x: unknown) => { const r = loadMesh(x); return r.ok ? 'ok' : `${r.error.code}: ${r.error.message}`; };

    it('loads an arc of up to one turn, with room for rounding', () => {
        expect(message(withArc().doc)).toBe('ok');
        expect(message(withArc({ sweepAngle: -2 * Math.PI * (1 + 1e-9) }).doc)).toBe('ok');
    });

    it('refuses a sweep of many turns, a number that is not finite, and a number left out', () => {
        const turns = withArc({ sweepAngle: 2 * Math.PI * 1000 });
        expect(message(turns.doc)).toBe(`unreadable: The curve of half-edge ${turns.edge} turns 1,000 times; a stored curve turns once at most.`);
        const radius = withArc({ radius: -Infinity });
        expect(message(radius.doc)).toBe(`unreadable: The curve of half-edge ${radius.edge} holds -Infinity where it needs a finite number in range.`);
        // As JSON.parse reads an overflowing number.
        expect(message(JSON.parse(JSON.stringify(withArc().doc).replace('"radius":1', '"radius":1e400')))).toMatch(/holds Infinity/);
        const center = withArc({ center: [0, NaN, 0] });
        expect(message(center.doc)).toBe(`unreadable: The curve of half-edge ${center.edge} holds NaN where it needs a finite number in range.`);
        for (const field of ['radius', 'sweepAngle', 'startAngle']) {
            const left = withArc({}, field);
            expect(message(left.doc)).toBe(`unreadable: The curve of half-edge ${left.edge} leaves out a number it needs.`);
        }
        const controls = withArc({ type: 'bezier-cubic', controls: [[0, 0, 0], [], [1, 1, 0], [1, 0, 0]] });
        expect(message(controls.doc)).toMatch(/leaves out a number it needs/);
    });

    it('refuses the same in a curve a face surface holds, and in the tables faces share', () => {
        const doc = cube().toJSON() as unknown as { faces: Array<Record<string, unknown>> } & Record<string, unknown>;
        doc.faces[0].surface = { kind: 'trimmed-rail', railA: arc({ sweepAngle: 1e12 }), railB: arc(), sourceKind: 'ruled' };
        expect(message(doc)).toMatch(new RegExp(`^unreadable: A curve in the surface of face ${String(doc.faces[0].id)} turns 159,000,000,000 times`));
        const shared = cube().toJSON() as unknown as Record<string, unknown>;
        shared.curveGrids = [{ points: [0, Infinity] }];
        expect(message(shared)).toBe('unreadable: A surface the faces share holds Infinity where it needs a finite number in range.');
    });

    it('refuses an id that is not a string without throwing, whatever its toString', () => {
        const doc = cube().toJSON() as unknown as { vertices: Array<Record<string, unknown>> };
        doc.vertices[0].id = { toString: 1 };
        expect(message(doc)).toBe('unreadable: An entity\'s id is {"toString":1}, not a non-empty string.');
    });
});

describe('loadMesh holds stored geometry to types and ranges a drawing can finish', () => {
    const message = (x: unknown) => { const r = loadMesh(x); return r.ok ? 'ok' : `${r.error.code}: ${r.error.message}`; };
    type Doc = { vertices: Array<Record<string, unknown>>; halfEdges: Array<Record<string, unknown>>; faces: Array<Record<string, unknown>> };
    const withCurve = (curve: unknown): Doc => {
        const doc = cube().toJSON() as unknown as Doc;
        doc.halfEdges[0].curve = curve;
        return doc;
    };
    const bezier = (controls: unknown, weights?: unknown) => ({ type: 'rational-bezier-cubic', controls, ...(weights === undefined ? {} : { weights }) });
    const four = [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]];

    it('loads curves of ordinary size and weight', () => {
        expect(message(withCurve(bezier(four, [1, 0.5, 0.5, 1])))).toBe('ok');
        expect(message(withCurve(bezier([[0, 0, 0], [0, 1e-30, 0], [1, 1, 0], [1, 0, 0]], [1, 1, 1, 1])))).toBe('ok');
    });

    it('refuses a value of the wrong kind in a list of numbers, and a point with a coordinate left out', () => {
        expect(message(withCurve(bezier([[0, 0, 0], [0, '__proto__', 0], [1, 1, 0], [1, 0, 0]])))).toMatch(/holds "__proto__" where it needs a finite number in range/);
        expect(message(withCurve(bezier([[0, 0, 0], [0, null, 0], [1, 1, 0], [1, 0, 0]])))).toMatch(/holds null where/);
        expect(message(withCurve(bezier([[0, 0, 0], [0, 1], [1, 1, 0], [1, 0, 0]])))).toMatch(/leaves out a number it needs/);
    });

    it('refuses numbers far past the model, tiny numbers, weights out of range and knots that go back', () => {
        expect(message(withCurve(bezier([[0, 0, 0], [0, 1e9, 0], [1, 1, 0], [1, 0, 0]])))).toMatch(/holds 1000000000 where/);
        expect(message(withCurve(bezier([[0, 0, 0], [0, -1e308, 0], [1, 1, 0], [1, 0, 0]])))).toMatch(/holds -1e\+308 where/);
        expect(message(withCurve({ type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 5e-324, startAngle: 0, sweepAngle: 1, refAxis: [1, 0, 0] }))).toMatch(/holds 5e-324 where/);
        expect(message(withCurve({ type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 1, startAngle: -1e12, sweepAngle: 1, refAxis: [1, 0, 0] }))).toMatch(/holds -1000000000000 where/);
        for (const w of [0, -1, 5e-324, 1e7]) expect(message(withCurve(bezier(four, [1, w, 1, 1])))).toMatch(/where it needs a finite number in range/);
        const doc = cube().toJSON() as unknown as Doc;
        doc.faces[0].surface = { kind: 'nurbs-surface', knotsU: [0, 0, 1, 0.5], knotsV: [0, 0, 1, 1] };
        expect(message(doc)).toMatch(/^unreadable: The surface of face .* holds 0.5 where/);
    });

    it('refuses nesting past 32 levels without overflowing the stack', () => {
        let deep: unknown = [0, 0, 0];
        for (let i = 0; i < 100_000; i++) deep = [deep];
        expect(message(withCurve(bezier([[0, 0, 0], deep, [1, 1, 0], [1, 0, 0]])))).toMatch(/nests more than 32 levels deep/);
    });

    it('refuses a vertex farther out than a trillion', () => {
        const doc = cube().toJSON() as unknown as Doc;
        doc.vertices[0].position = [0, 0, 1e308];
        const started = performance.now();
        expect(message(doc)).toMatch(/farther out than 1,000,000,000,000 on an axis/);
        expect(performance.now() - started).toBeLessThan(2000);
    });
});
