import { describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { MeshHistory } from '../commands/MeshHistory';
import { StateChangeCommand } from '../commands/MeshCommands';
import { parseTolerance } from './EntityTolerance';
import { edgeTolerance, meshHasTolerance, setEdgeTolerance, setVertexTolerance, vertexTolerance } from './ToleranceOps';
import { checkTolerances } from './ToleranceRule';
import { TOLERANCE_CAP_REL } from '../math/tolerances/halfEdge';

/** A unit cube, every face flat: the only faces a tolerant edge may border. */
function cube(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    return mesh;
}

const anEdge = (mesh: HalfEdgeMesh): HalfEdge => [...mesh.halfEdges.values()].find((h) => h.face && h.twin?.face)!;
const rule35 = (mesh: HalfEdgeMesh) => validateMesh(mesh, '+1', { expectClosed: true }).filter((e) => e.includes('[rule35]'));

describe('ADR-126 D2: entity tolerances', () => {
    it('an authored mesh carries none, and saves as it did before the fields existed', () => {
        const mesh = cube();
        expect(meshHasTolerance(mesh)).toBe(false);
        expect(JSON.stringify(mesh.toJSON())).not.toContain('"tol"');
        expect(rule35(mesh)).toEqual([]);
    });

    it('an edge tolerance sits on both halves, and its vertices have it through the edge', () => {
        const mesh = cube();
        const h = anEdge(mesh);
        setEdgeTolerance(h, 1e-6);
        expect(h.tol).toBe(1e-6);
        expect(h.twin!.tol).toBe(1e-6);
        expect(edgeTolerance(h.twin!)).toBe(1e-6);
        expect(vertexTolerance(h.vertex)).toBe(1e-6);
        expect(h.vertex.tol).toBeUndefined();
        expect(rule35(mesh)).toEqual([]);

        setEdgeTolerance(h, undefined);
        expect(meshHasTolerance(mesh)).toBe(false);
    });

    it('a vertex stores its own only above its edges', () => {
        const mesh = cube();
        const h = anEdge(mesh);
        setEdgeTolerance(h, 1e-6);
        setVertexTolerance(h.vertex, 5e-7);
        expect(h.vertex.tol).toBeUndefined();
        setVertexTolerance(h.vertex, 3e-6);
        expect(h.vertex.tol).toBe(3e-6);
        expect(vertexTolerance(h.vertex)).toBe(3e-6);
        expect(rule35(mesh)).toEqual([]);
    });

    it('save and load carry tolerances; a broken one is dropped on load', () => {
        const mesh = cube();
        const h = anEdge(mesh);
        setEdgeTolerance(h, 2e-6);
        setVertexTolerance(h.vertex, 4e-6);
        const json = mesh.toJSON();

        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(json);
        expect(loaded.halfEdges.get(h.id)!.tol).toBe(2e-6);
        expect(loaded.halfEdges.get(h.twin!.id)!.tol).toBe(2e-6);
        expect(loaded.vertices.get(h.vertex.id)!.tol).toBe(4e-6);
        expect(JSON.stringify(loaded.toJSON())).toBe(JSON.stringify(json));

        expect(parseTolerance(-1)).toBeUndefined();
        expect(parseTolerance(Number.NaN)).toBeUndefined();
        expect(parseTolerance('1e-6')).toBeUndefined();
        expect(parseTolerance(0)).toBeUndefined();
    });

    it('a saved tolerance over the cap loads clamped to the cap, with one warning line (D8)', () => {
        const mesh = cube();
        const h = anEdge(mesh);
        setEdgeTolerance(h, 2e-6);
        const json = JSON.parse(JSON.stringify(mesh.toJSON()));
        const cap = TOLERANCE_CAP_REL * Math.sqrt(3);
        // A hand edit: the edge and one of its vertices put far over the cap.
        for (const e of json.halfEdges) if (e.tol !== undefined) e.tol = 0.5;
        const v = json.vertices.find((r: { id: string }) => r.id === h.vertex.id);
        v.tol = 0.7;

        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const loaded = new HalfEdgeMesh();
            loaded.fromJSON(json);
            expect(loaded.halfEdges.get(h.id)!.tol).toBeCloseTo(cap, 15);
            expect(loaded.halfEdges.get(h.twin!.id)!.tol).toBe(loaded.halfEdges.get(h.id)!.tol);
            expect(loaded.vertices.get(h.vertex.id)!.tol).toBeCloseTo(cap, 15);
            const lines = warn.mock.calls.filter((c) => String(c[0]).includes('entity tolerance(s) over the cap'));
            expect(lines).toHaveLength(1);
            expect(String(lines[0][0])).toContain('3 entity tolerance(s)');
            expect(rule35(loaded)).toEqual([]);
        } finally {
            warn.mockRestore();
        }
    });

    it('a tolerance within the cap loads as saved, with no warning (D8)', () => {
        const mesh = cube();
        setEdgeTolerance(anEdge(mesh), 2e-6);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            new HalfEdgeMesh().fromJSON(mesh.toJSON());
            expect(warn.mock.calls.filter((c) => String(c[0]).includes('entity tolerance(s) over the cap'))).toHaveLength(0);
        } finally {
            warn.mockRestore();
        }
    });

    it('both pieces of a split tolerant edge keep its tolerance (D7)', () => {
        const mesh = cube();
        const h = anEdge(mesh);
        setEdgeTolerance(h, 1e-6);
        const a = h.twin!.vertex.position, b = h.vertex.position;
        const mid = mesh.splitEdge(h, a.clone().add(b).multiplyScalar(0.5));
        const pieces = [...mesh.halfEdges.values()].filter((e) => e.vertex === mid || e.twin?.vertex === mid);
        expect(pieces).toHaveLength(4);
        for (const e of pieces) expect(e.tol).toBe(1e-6);
        expect(vertexTolerance(mid)).toBe(1e-6);
        expect(rule35(mesh)).toEqual([]);
    });

    it('a vertex split from a straight edge takes its tolerant end\'s tolerance (D7)', () => {
        // A ruled face at the edge meets the tolerant end only within its
        // band, so it may stand off the line by up to it along the way.
        const mesh = cube();
        const h = anEdge(mesh);
        setVertexTolerance(h.vertex, 3e-6);
        const a = h.twin!.vertex.position, b = h.vertex.position;
        const mid = mesh.splitEdge(h, a.clone().lerp(b, 0.25));
        expect(mid.tol).toBe(3e-6);
        expect(rule35(mesh)).toEqual([]);
        const plain = cube();
        const g = anEdge(plain);
        expect(plain.splitEdge(g, g.twin!.vertex.position.clone().lerp(g.vertex.position, 0.5)).tol).toBeUndefined();
    });
});

describe('ADR-126 D7: tolerances are carried', () => {
    it('by a copy', () => {
        const mesh = cube();
        const h = anEdge(mesh);
        setEdgeTolerance(h, 1e-6);
        setVertexTolerance(h.vertex, 3e-6);
        const map = mesh.duplicateEntitiesMapped(new Set(mesh.vertices.keys()));
        const copy = mesh.halfEdges.get(map.halfEdges.get(h.id)!)!;
        expect(copy.tol).toBe(1e-6);
        expect(copy.twin!.tol).toBe(1e-6);
        expect(mesh.vertices.get(map.vertices.get(h.vertex.id)!)!.tol).toBe(3e-6);
        expect(checkTolerances(mesh)).toEqual([]);
    });

    it('by undo and redo', () => {
        const mesh = cube();
        const cm = new MeshHistory();
        const h = anEdge(mesh);
        const before = mesh.toJSON();
        setEdgeTolerance(h, 1e-6);
        setVertexTolerance(h.vertex, 3e-6);
        cm.execute(new StateChangeCommand(mesh, before, mesh.toJSON(), 'tolerance'));
        cm.undo();
        expect(meshHasTolerance(mesh)).toBe(false);
        cm.redo();
        const again = mesh.halfEdges.get(h.id)!;
        expect(again.tol).toBe(1e-6);
        expect(again.twin!.tol).toBe(1e-6);
        expect(again.vertex.tol).toBe(3e-6);
    });
});

describe('validator rule 35 (ADR-126 D8)', () => {
    it('a tolerance on one half only', () => {
        const mesh = cube();
        anEdge(mesh).tol = 1e-6;
        expect(rule35(mesh).join('\n')).toMatch(/twin/);
    });

    it('a tolerance over the cap', () => {
        const mesh = cube();
        setEdgeTolerance(anEdge(mesh), 10 * TOLERANCE_CAP_REL * Math.sqrt(3));
        expect(rule35(mesh).join('\n')).toMatch(/over the cap/);
    });

    it('a vertex tolerance below its edge', () => {
        const mesh = cube();
        const h = anEdge(mesh);
        setEdgeTolerance(h, 2e-6);
        h.vertex.tol = 1e-6;
        expect(rule35(mesh).join('\n')).toMatch(/below its edge/);
    });

    it('a tolerant edge on an authored curved face (D3)', () => {
        const mesh = cube();
        const h = anEdge(mesh);
        setEdgeTolerance(h, 1e-6);
        h.face!.surface = { kind: 'host-patch' } as never;
        expect(checkTolerances(mesh).join('\n')).toMatch(/'host-patch' face/);
    });
});
