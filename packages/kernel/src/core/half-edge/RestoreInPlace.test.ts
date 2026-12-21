import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { carryGeometryWithVertices } from './CarryTransform';
import { validateMesh } from './MeshValidator';
import { restoreFromSnapshot } from './RestoreInPlace';
import { indexEdgesAndFaces } from './HalfEdgeMeshIO';

function field(n: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (let i = 0; i < n; i++) {
        const x = (i % 4) * 3, y = Math.floor(i / 4) * 3;
        addCuboidShell(mesh, { min: new Vector3(x, y, 0), max: new Vector3(x + 2, y + 2, 1 + (i % 3)) });
    }
    return mesh;
}

/** A deterministic stream in [0, 1). */
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}

/** What the spatial index answers, as id sets (cell order is not compared). */
function indexAnswers(mesh: HalfEdgeMesh, seed: number): string[][] {
    const r = rng(seed);
    const out: string[][] = [];
    for (let i = 0; i < 40; i++) {
        const p = new Vector3(r() * 14 - 1, r() * 14 - 1, r() * 5 - 1);
        out.push(mesh.spatialIndex.query(p, 0.5 + r() * 2).map((it) => it.id).sort());
        const dir = new Vector3(r() - 0.5, r() - 0.5, r() - 0.5);
        out.push(mesh.spatialIndex.raycast(p, dir, 0, 100, r() * 2).map((it) => it.id).sort());
    }
    return out;
}

/**
 * The mesh `fromJSON` makes of `snapshot`, its index rebuilt with cells of
 * `cell`: a load sizes the cell to the model (ADR-122 P1), and a mesh
 * restored in place keeps the cell it had.
 */
function rebuilt(snapshot: ReturnType<HalfEdgeMesh['toJSON']>, cell: number): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    m.fromJSON(snapshot);
    if (m.spatialIndex.cellSize !== cell) {
        m.spatialIndex.setCellSize(cell);
        for (const v of m.vertices.values()) m.spatialIndex.insert({ id: v.id, position: v.position, type: 'vertex' });
        indexEdgesAndFaces(m, cell);
    }
    return m;
}

describe('restoreFromSnapshot', () => {
    it('puts moved vertices back in place, leaving the mesh and its index as fromJSON would', () => {
        const mesh = field(12);
        const snapshot = mesh.toJSON();
        const reference = rebuilt(snapshot, mesh.spatialIndex.cellSize);
        const r = rng(7);
        const ids = [...mesh.vertices.keys()];
        // Several preview frames: restore, then move a different set.
        for (let frame = 0; frame < 6; frame++) {
            expect(restoreFromSnapshot(mesh, snapshot)).toBe(true);
            expect(mesh.toJSON()).toEqual(snapshot);
            const delta = new Vector3(r() * 4 - 2, r() * 4 - 2, r() * 2);
            for (let k = 0; k < 8; k++) {
                const v = mesh.vertices.get(ids[Math.floor(r() * ids.length)])!;
                v.position.add(delta);
                mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
            }
        }
        expect(restoreFromSnapshot(mesh, snapshot)).toBe(true);
        expect(mesh.toJSON()).toEqual(snapshot);
        expect(indexAnswers(mesh, 3)).toEqual(indexAnswers(reference, 3));
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('keeps the element objects when it restores in place', () => {
        const mesh = field(2);
        const snapshot = mesh.toJSON();
        const v = mesh.vertices.values().next().value!;
        v.position.x += 1;
        expect(restoreFromSnapshot(mesh, snapshot)).toBe(true);
        expect(mesh.vertices.get(v.id)).toBe(v);
        expect(v.position.toArray()).toEqual(snapshot.vertices[0].position);
    });

    it('does nothing to an unchanged mesh', () => {
        const mesh = field(3);
        const snapshot = mesh.toJSON();
        const faces = [...mesh.faces.values()];
        expect(restoreFromSnapshot(mesh, snapshot)).toBe(true);
        expect([...mesh.faces.values()]).toEqual(faces);
    });

    it('rebuilds when a curve changed with the vertices', () => {
        const { mesh } = buildMonogonSolid({ center: new Vector3(1, 2, 3), axis: new Vector3(0, 0, 1), radius: 2, height: 3 });
        const snapshot = mesh.toJSON();
        const top = new Set([...mesh.vertices.values()].filter((v) => v.position.z > 4).map((v) => v.id));
        const move = new Matrix4().makeTranslation(0.5, 0, 0);
        for (const id of top) mesh.vertices.get(id)!.position.applyMatrix4(move);
        carryGeometryWithVertices(mesh, top, move);
        expect(restoreFromSnapshot(mesh, snapshot)).toBe(false);
        expect(mesh.toJSON()).toEqual(snapshot);
        expect(indexAnswers(mesh, 5)).toEqual(indexAnswers(rebuilt(snapshot, mesh.spatialIndex.cellSize), 5));
    });

    it('rebuilds when the topology changed', () => {
        const mesh = field(2);
        const snapshot = mesh.toJSON();
        addCuboidShell(mesh, { min: new Vector3(20, 0, 0), max: new Vector3(21, 1, 1) });
        expect(restoreFromSnapshot(mesh, snapshot)).toBe(false);
        expect(mesh.toJSON()).toEqual(snapshot);
    });

    it('rebuilds when a record other than a position changed', () => {
        const mesh = field(2);
        const snapshot = mesh.toJSON();
        const he = mesh.halfEdges.values().next().value!;
        he.isSoft = true;
        expect(restoreFromSnapshot(mesh, snapshot)).toBe(false);
        expect(mesh.toJSON()).toEqual(snapshot);
    });
});
