/**
 * Rule 30 read one connected part at a time, and rules 25 and 30 in the
 * scoped check a large model gets after an edit.
 *
 * The fixture is a drawing whose last sheet joined the inside of a pocket
 * to its outside: valid by every other rule, its b₁ is −1.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { partCountViolations } from './RadialEdgeOps';
import { loadRadialRing } from './RadialRingCore';
import { checkWhole, checkWrites, trackWrites } from './ScopedValidation';
import { validateMesh } from './MeshValidator';
import { NEGATIVE_PART } from './ComplexParts.testutil';

const NEGATIVE = 'Complex (V=11, E=15, F=6, H=0, χ=2, b0=1, b1=-1, b2=0): b1 is negative';

function drawing(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(NEGATIVE_PART as unknown as Parameters<HalfEdgeMesh['fromJSON']>[0]);
    return mesh;
}

/** A closed loop of loose lines, off every plane: a part of its own, its b₁ 1. */
function addLooseLoop(mesh: HalfEdgeMesh): HalfEdge[] {
    const vs = [[20, 0, 0], [22, 0, 0], [22, 2, 1], [20, 2, 0], [19, 1, 3]].map(([x, y, z]) => mesh.addVertex(new Vector3(x, y, z)));
    vs.forEach((v, i) => mesh.makeFaceEdge(v, vs[(i + 1) % vs.length]));
    return [...mesh.halfEdges.values()].filter((h) => vs.includes(h.vertex));
}

beforeAll(async () => { await loadRadialRing(); });

describe('rule 30 on each connected part', () => {
    it('a closed loop of loose lines does not hide the part whose b₁ is negative', () => {
        const mesh = drawing();
        expect(validateMesh(mesh)).toEqual([NEGATIVE]);
        addLooseLoop(mesh);
        expect(validateMesh(mesh)).toEqual([NEGATIVE]);
    });

    it('reads only the parts the seeds are in', () => {
        const mesh = drawing();
        const loop = addLooseLoop(mesh);
        const drawn = [...mesh.halfEdges.values()][0];
        expect(partCountViolations(mesh, loop)).toEqual([]);
        expect(partCountViolations(mesh, [drawn])).toEqual([NEGATIVE]);
    });
});

describe('the scoped check of a large model reads rules 25 and 30', () => {
    /** The entities the edit is said to have written: one line of the drawing. */
    const oneLine = (mesh: HalfEdgeMesh): HalfEdge[] => {
        const h = [...mesh.halfEdges.values()].find((x) => x.radialNext)!;
        return [h, h.twin!];
    };

    it('a part whose b₁ is negative is fresh, in the words of the whole check', () => {
        const mesh = drawing();
        for (let i = 0; i < 10; i++) addCuboidShell(mesh, { min: new Vector3(30 + i * 3, 0, 0), max: new Vector3(32 + i * 3, 2, 1) });
        addLooseLoop(mesh);
        expect(checkWrites(mesh, oneLine(mesh), new Set()).fresh).toEqual([NEGATIVE]);
        expect(checkWhole(mesh, new Set()).fresh).toContain(NEGATIVE);
        // An edit elsewhere is not refused for it.
        const box = [...mesh.faces.values()].at(-1)!;
        expect(checkWrites(mesh, [box], new Set()).fresh).toEqual([]);
    });

    it('a part that was wrong before the edit does not refuse the edit', () => {
        const mesh = drawing();
        const known = new Set<string>();
        const v = mesh.halfEdges.values().next().value!.vertex;
        // The edit adds a line, so the part's counts read otherwise than before it.
        const end = mesh.addVertex(new Vector3(-5, -5, 5));
        const line = mesh.makeFaceEdge(v, end);
        const { fresh, confirmFresh } = checkWrites(mesh, [...oneLine(mesh), end], known);
        expect(fresh).toHaveLength(1);
        expect(line).toBeTruthy();
        mesh.deleteEntities(new Set([end.id])); // rolled back
        expect(confirmFresh()).toBe(false);
        expect(known).toContain(fresh[0]);
    });

    it('a half-edge left out of its vertex ring is fresh', () => {
        const mesh = new HalfEdgeMesh();
        for (let i = 0; i < 5; i++) addCuboidShell(mesh, { min: new Vector3(i * 3, 0, 0), max: new Vector3(i * 3 + 2, 2, 1) });
        const tracker = trackWrites(mesh)!;
        tracker.take();
        const h = [...mesh.halfEdges.values()][30];
        h.rotationNext = h.rotationNext!.rotationNext;
        const { fresh } = checkWrites(mesh, tracker.take().entities, new Set());
        expect(fresh.some((e) => e.startsWith('Vertex ring:'))).toBe(true);
        expect(validateMesh(mesh).some((e) => e.startsWith('Vertex ring:'))).toBe(true);
        tracker.close();
    });
});
