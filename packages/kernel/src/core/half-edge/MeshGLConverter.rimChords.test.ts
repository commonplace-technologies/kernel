/**
 * A trimmed-patch face's render / compose triangles (`TrimmedPatch.ts`
 * `session` → `halfEdgeToMeshGL`) hold no chord between two samples of
 * one rim: the face across may clip the same chord, and the soup then
 * holds it twice each way (`GridRimChordFlip.ts`).
 *
 * ABC 00068511 (bodies 5, 7 and 8 at the default render deviation): two
 * B-spline faces each fanned one shared edge's samples from a corner,
 * differently, so `cancelFins` (which drops only two coincident
 * triangles) could not take the pair out; 2, 2 and 4 directed sides were
 * held twice. That model's geometry may not be committed; the fixture
 * is the NIST CTC 02 cut-out the Boolean's flip was pinned on
 * (`test-models/kernel/nist-ctc02-rim-chord-faces.json`, see
 * a host test), whose two faces clipped rim chords on the
 * render path too.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { meshFromJSON } from './HalfEdgeMeshIO';
import { halfEdgeToMeshGL, type MeshGLGridReport } from './MeshGLConverter';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';

const FIXTURE = join(__dirname, '..', '..', '..', '..', '..', 'test-models', 'kernel', 'nist-ctc02-rim-chord-faces.json');

describe('render soup of NIST CTC 02 faces a67 and a6n', () => {
    // Read in `beforeAll`: reading a model needs the edit lane, which the
    // test setup loads only once collection is over.
    const mesh = new HalfEdgeMesh();
    let faces!: Face[];
    let ids!: Map<string, number>;
    const report: MeshGLGridReport = { gridFaceIds: new Set(), edgeSampleIndices: new Map() };
    let soup!: ReturnType<typeof halfEdgeToMeshGL>;
    let tv!: Uint32Array;
    beforeAll(async () => {
        meshFromJSON(mesh, JSON.parse(readFileSync(FIXTURE, 'utf8')));
        faces = [...mesh.faces.values()];
        ids = new Map(faces.map((f, i) => [f.id, i]));
        await loadDevelopedArcEvaluator();
        soup = halfEdgeToMeshGL(mesh, 0, undefined, ids, report);
        tv = soup.triVerts;
    });

    it('comes off the grid for both faces', () => {
        expect(faces).toHaveLength(2);
        expect(report.gridFaceIds.size).toBe(2);
    });

    it('has no triangle of three samples of one rim', () => {
        // Per face, each rim (the face across, or the edge when open) → its samples.
        const rims = new Map<number, Map<unknown, Set<number>>>();
        for (const face of faces) {
            const own = new Map<unknown, Set<number>>();
            for (const he of mesh.halfEdges.values()) {
                if (he.face !== face) continue;
                const key = he.twin?.face ?? he;
                const set = own.get(key) ?? new Set<number>();
                for (const i of report.edgeSampleIndices!.get(he.id) ?? []) set.add(i);
                own.set(key, set);
            }
            rims.set(ids.get(face.id)!, own);
        }
        let onRim = 0;
        for (let t = 0; t < tv.length; t += 3) {
            const tri = [tv[t], tv[t + 1], tv[t + 2]];
            for (const set of rims.get(soup.faceID![t / 3])!.values()) if (tri.every((i) => set.has(i))) onRim++;
        }
        expect(onRim).toBe(0);
    });

    it('holds no side more than twice', () => {
        const n = new Map<string, number>();
        for (let t = 0; t < tv.length; t += 3) {
            for (let k = 0; k < 3; k++) {
                const a = tv[t + k], b = tv[t + ((k + 1) % 3)];
                const key = a < b ? `${a}|${b}` : `${b}|${a}`;
                n.set(key, (n.get(key) ?? 0) + 1);
            }
        }
        expect([...n.values()].filter((u) => u > 2)).toEqual([]);
    });
});
