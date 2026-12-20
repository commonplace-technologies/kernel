/**
 * Mesh-level lineage contract:
 *
 *   1. `HalfEdge.lineage` / `Face.lineage` round-trip through
 *      `toJSON` / `fromJSON` (which is also exactly what
 *      `SnapshotCommand` undo/redo and document save/load replay), and
 *      stay ABSENT when absent (pre-Phase-5 snapshots unchanged).
 *   2. Malformed serialized lineage is skipped, never thrown on.
 *   3. `extrudeFace` carries the source face's lineage forward onto
 *      every derived face (side walls + backfill cap) — the plan's
 *      "extruding a traced face carries the plan-camera origin forward".
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { EntityLineage } from '../lineage';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

/** Draw a unit square at z = 0 edge-by-edge; returns its detected face. */
function buildSquare(mesh: HalfEdgeMesh): Face {
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const v2 = mesh.addVertex(new Vector3(1, 0, 0));
    const v3 = mesh.addVertex(new Vector3(1, 1, 0));
    const v4 = mesh.addVertex(new Vector3(0, 1, 0));
    sketchDrawSegment(mesh, v1, v2);
    sketchDrawSegment(mesh, v2, v3);
    sketchDrawSegment(mesh, v3, v4);
    sketchDrawSegment(mesh, v4, v1);
    expect(mesh.faces.size).toBeGreaterThanOrEqual(1);
    return mesh.faces.values().next().value as Face;
}

const LINEAGE: EntityLineage = {
    authoringCamera: 'plan-cam-id',
    operationId: 'op-42',
    tracedFrom: ['seg-a', 'arc-b'],
};

describe('entity lineage mesh round-trip', () => {
    it('edge + face lineage survive toJSON/fromJSON; absent stays absent', () => {
        const mesh = new HalfEdgeMesh();
        const face = buildSquare(mesh);
        // Stamp one twin pair + the face; leave the rest lineage-free.
        const anyEdge = mesh.getFaceEdges(face, 'outer')[0];
        anyEdge.lineage = { ...LINEAGE, tracedFrom: [...LINEAGE.tracedFrom!] };
        anyEdge.twin!.lineage = anyEdge.lineage;
        face.lineage = { authoringCamera: 'plan-cam-id', operationId: 'op-42' };

        const json = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);

        const rEdge = restored.halfEdges.get(anyEdge.id)!;
        expect(rEdge.lineage).toEqual(LINEAGE);
        expect(restored.halfEdges.get(anyEdge.twin!.id)!.lineage).toEqual(LINEAGE);
        const rFace = restored.faces.get(face.id)!;
        expect(rFace.lineage).toEqual({ authoringCamera: 'plan-cam-id', operationId: 'op-42' });

        // Unstamped edges restore WITHOUT the key (absence ≡ absence).
        for (const he of restored.halfEdges.values()) {
            if (he.id === anyEdge.id || he.id === anyEdge.twin!.id) continue;
            expect(he.lineage).toBeUndefined();
        }
    });

    it('a lineage-free mesh serializes with no lineage keys (pre-Phase-5 shape)', () => {
        const mesh = new HalfEdgeMesh();
        buildSquare(mesh);
        const json = mesh.toJSON();
        for (const e of json.halfEdges) expect('lineage' in e).toBe(false);
        for (const f of json.faces) expect('lineage' in f).toBe(false);
    });

    it('malformed serialized lineage is skipped, never thrown on', () => {
        const mesh = new HalfEdgeMesh();
        const face = buildSquare(mesh);
        const json = mesh.toJSON();
        json.halfEdges[0].lineage = 'garbage';
        json.halfEdges[1].lineage = { operationId: 'missing-camera' };
        json.faces[0].lineage = ['not', 'an', 'object'];

        const restored = new HalfEdgeMesh();
        expect(() => restored.fromJSON(json)).not.toThrow();
        expect(restored.halfEdges.get(json.halfEdges[0].id)!.lineage).toBeUndefined();
        expect(restored.halfEdges.get(json.halfEdges[1].id)!.lineage).toBeUndefined();
        expect(restored.faces.get(face.id)!.lineage).toBeUndefined();
    });

    it('extrudeFace carries the source lineage onto every derived face', () => {
        const mesh = new HalfEdgeMesh();
        const face = buildSquare(mesh);
        face.lineage = { ...LINEAGE, tracedFrom: [...LINEAGE.tracedFrom!] };
        const preFaceIds = new Set(mesh.faces.keys());

        mesh.extrudeFace(face, 1);

        // Every face created by the extrusion carries an independent
        // CLONE of the source lineage — the prism (side walls + caps)
        // is wholly stamped with the traced footprint's origin.
        let derived = 0;
        for (const [id, f] of mesh.faces) {
            if (preFaceIds.has(id)) continue;
            derived++;
            expect(f.lineage).toEqual(LINEAGE);
            expect(f.lineage).not.toBe(face.lineage);
            expect(f.lineage!.tracedFrom).not.toBe(face.lineage!.tracedFrom);
        }
        expect(derived).toBeGreaterThanOrEqual(5);
        // Every face of the resulting prism carries the origin.
        for (const f of mesh.faces.values()) {
            expect(f.lineage?.authoringCamera).toBe('plan-cam-id');
        }
    });

    it('extrudeFace on a lineage-free face stamps nothing', () => {
        const mesh = new HalfEdgeMesh();
        const face = buildSquare(mesh);
        mesh.extrudeFace(face, 1);
        for (const f of mesh.faces.values()) {
            expect(f.lineage).toBeUndefined();
        }
    });
});
