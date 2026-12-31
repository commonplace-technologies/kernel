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

    it('still reads an absent or null reference as none', () => {
        const doc = saved();
        delete doc.mesh.halfEdges[0].rotationNext;
        doc.mesh.faces[0].innerLoops = [];
        expect(refusal(doc)).toBe('loaded');
    });
});
