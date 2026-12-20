/**
 * `HalfEdgeMesh.clone()` is a structural copy (`MeshClone.ts`).
 * It must give what `fromJSON(toJSON())` gave: the same saved form, the
 * same spatial index, and no value shared with the source.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { loadCurvedSurfaceBuilders } from './CurvedSurfaceBuildersCore';
import { loadEditLane } from './EditLane';
import { cloneMeshInto } from './MeshClone';
import { parseCurvedFoldRecord } from './CurvedFoldRecord';

beforeAll(async () => {
    await loadCurvedSurfaceBuilders();
    await loadEditLane();
});

function viaJSON(m: HalfEdgeMesh): HalfEdgeMesh {
    const c = new HalfEdgeMesh();
    c.fromJSON(m.toJSON());
    return c;
}

/** The copy saves as the round trip does, and its index answers alike. */
function expectSameAsRoundTrip(m: HalfEdgeMesh): HalfEdgeMesh {
    const copy = new HalfEdgeMesh();
    expect(cloneMeshInto(m, copy)).toBe(true);
    const ref = viaJSON(m);
    expect(JSON.stringify(copy.toJSON())).toBe(JSON.stringify(ref.toJSON()));
    expect(copy.spatialIndex.cellSize).toBe(ref.spatialIndex.cellSize);
    const ids = (mesh: HalfEdgeMesh, p: Vector3) => mesh.spatialIndex.query(p, 2.5).map(i => `${i.type}:${i.id}`);
    for (const v of [...m.vertices.values()].slice(0, 40)) {
        expect(ids(copy, v.position)).toEqual(ids(ref, v.position));
    }
    return copy;
}

function cuboids(n: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (let i = 0; i < n; i++) {
        addCuboidShell(mesh, { min: new Vector3(i * 3, 0, 0), max: new Vector3(i * 3 + 2, 2, 1 + (i % 3)) });
    }
    return mesh;
}

function cylinders(n: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (let i = 0; i < n; i++) {
        const { face: disk } = mesh.makeCircleEdge(new Vector3(i * 3, 0, 0), 1, new Vector3(0, 0, 1));
        const baseOuterTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, 1 + i);
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    }
    return mesh;
}

describe('HalfEdgeMesh.clone (structural copy)', () => {
    it('copies a cuboid field as the JSON round trip does', () => {
        expectSameAsRoundTrip(cuboids(12));
    });

    it('copies curved edges and surfaces, sharing each curve between its halves', () => {
        const m = cylinders(4);
        const copy = expectSameAsRoundTrip(m);
        for (const h of copy.halfEdges.values()) {
            if (h.curve.type !== 'line' && h.twin) expect(h.twin.curve).toBe(h.curve);
        }
    });

    it('carries an edge\'s fold steps and curved-fold record, unshared', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 3) });
        const e = [...m.halfEdges.values()][0];
        e.foldSteps = [0, 0.25, 0.5];
        const record = parseCurvedFoldRecord({
            degrees: 30, ground: true,
            plan: { kind: 'arc', center: [0, 0], radius: 1, startAngle: 0, sweepAngle: 1, ground: 'inside' },
            corners: [[0, 0], [1, 0], [1, 1], [0, 1], [1, -1], [0, -1]],
            curves: { crease: { type: 'line' } },
            surfaces: { ground: 'planar', other: 'ruled' },
        });
        expect(record).toBeDefined();
        e.curvedFold = record;
        const copy = expectSameAsRoundTrip(m);
        const c = copy.halfEdges.get(e.id)!;
        expect(c.foldSteps).toEqual([0, 0.25, 0.5]);
        expect(c.foldSteps).not.toBe(e.foldSteps);
        expect(c.curvedFold).toEqual(record);
        expect(c.curvedFold).not.toBe(record);
    });

    it('carries the optional fields, and shares no value with the source', () => {
        const m = cuboids(2);
        const v = m.vertices.values().next().value!;
        const [h] = m.halfEdges.values();
        const f = m.faces.values().next().value!;
        v.tags = new Set(['a']) as never;
        v.hidden = true;
        v.tol = 1e-4;
        v.isPoint = true;
        h.isSoft = true;
        h.tags = new Set(['b']) as never;
        h.attachedToEdgeId = 'some-edge';
        h.lineage = { op: 'push', from: [] } as never;
        f.color = '#123456';
        f.kind = 'exterior';
        f.semanticType = 'wall';
        f.lid = true;
        f.hidden = true;
        f.tags = new Set(['c']) as never;
        const copy = expectSameAsRoundTrip(m);

        const cv = copy.vertices.get(v.id)!;
        const ch = copy.halfEdges.get(h.id)!;
        const cf = copy.faces.get(f.id)!;
        expect(cv).not.toBe(v);
        expect(cv.position).not.toBe(v.position);
        expect(cv.tags).not.toBe(v.tags);
        expect(ch.tags).not.toBe(h.tags);
        expect(cf.tags).not.toBe(f.tags);
        expect(ch.twin).toBe(copy.halfEdges.get(h.twin!.id));
        expect(cf.outerLoop).toBe(copy.halfEdges.get(f.outerLoop!.id));
        cv.position.set(99, 99, 99);
        expect(v.position.x).not.toBe(99);
    });

    it('copies a detached wire and its vertex rings', () => {
        const m = cuboids(1);
        const a = m.addVertex(new Vector3(10, 10, 0));
        const { vertex: b } = m.makeEdgeVertex(a, new Vector3(11, 10, 0));
        m.makeEdgeVertex(b, new Vector3(11, 12, 0));
        expectSameAsRoundTrip(m);
    });

    it('copies every fuzz corpus start state as the round trip does', () => {
        const dir = join(__dirname, '../../../../../tests/core/tests/fuzz/corpus');
        const files = readdirSync(dir).filter(f => f.endsWith('.json'));
        expect(files.length).toBeGreaterThan(0);
        for (const f of files) {
            const doc = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { meshStartJSON?: unknown };
            if (!doc.meshStartJSON) continue;
            const start = typeof doc.meshStartJSON === 'string' ? JSON.parse(doc.meshStartJSON) : doc.meshStartJSON;
            const m = new HalfEdgeMesh();
            m.fromJSON(start);
            expectSameAsRoundTrip(m);
        }
    });

    it('does not share the journal with the source', () => {
        const m = cuboids(1);
        const copy = m.clone();
        expect(copy.journal).not.toBe(m.journal);
        const v = copy.vertices.values().next().value!;
        expect(m.vertices.get(v.id)).not.toBe(v);
    });

    it('leaves a mesh holding an entity under another id to the round trip', () => {
        const m = cuboids(1);
        const [k, v] = m.vertices.entries().next().value!;
        m.vertices.delete(k);
        m.vertices.set('not-its-id', v);
        expect(cloneMeshInto(m, new HalfEdgeMesh())).toBe(false);
    });
});
