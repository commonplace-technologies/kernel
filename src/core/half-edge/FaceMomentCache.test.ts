/**
 * The per-face moment cache (`FaceMomentCache.ts`): a face's moments are
 * moved exactly between origins, a copy of a face hits its original's
 * entry, a changed face misses, and a curved shell's volume is read off
 * its faces' moments, a copy's the same.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshFromJSON, meshToJSON } from './HalfEdgeMeshIO';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { computeFaceMoments } from './FaceArea';
import { FACE_MOMENT_CACHE_STATS, setFaceMomentCacheEnabled } from './FaceMomentCache';
import { MOMENT_COUNT, addMomentSample, newMoments, translateMoments } from './SurfaceMoments';
import { computeSignedVolume } from './MeshValidator';

const close = (a: Float64Array, b: Float64Array, rel = 1e-12): void => {
    let scale = 0;
    for (let i = 0; i < MOMENT_COUNT; i++) scale = Math.max(scale, Math.abs(a[i]), Math.abs(b[i]));
    for (let i = 0; i < MOMENT_COUNT; i++) expect(Math.abs(a[i] - b[i])).toBeLessThanOrEqual(rel * scale);
};

afterEach(() => setFaceMomentCacheEnabled(true));

describe('translateMoments', () => {
    it('moves every entry to another origin as if the samples were taken there', () => {
        let seed = 11;
        const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
        const o1 = new Vector3(0.3, -1.2, 2.5);
        const o2 = new Vector3(-4, 7, 0.5);
        const m1 = newMoments(), m2 = newMoments();
        for (let s = 0; s < 40; s++) {
            const p = new Vector3(r(), r(), r()).multiplyScalar(3);
            const n = new Vector3(r(), r(), r());
            const a = Math.abs(r());
            addMomentSample(m1, p.x - o1.x, p.y - o1.y, p.z - o1.z, n.x, n.y, n.z, a);
            addMomentSample(m2, p.x - o2.x, p.y - o2.y, p.z - o2.z, n.x, n.y, n.z, a);
        }
        close(translateMoments(m1, [o1.x - o2.x, o1.y - o2.y, o1.z - o2.z]), m2, 1e-12);
    });
});

describe('cachedFaceMoments', () => {
    const solid = () => buildMonogonSolid({ center: new Vector3(1, 2, 3), radius: 2, height: 5 }).mesh;

    it('measures a face once: a copy of the mesh hits, about any origin, with the measured moments', () => {
        const mesh = solid();
        const o = new Vector3(5, -1, 2);
        setFaceMomentCacheEnabled(false);
        const fresh = [...mesh.faces.values()].map((f) => computeFaceMoments(mesh, f, o));
        setFaceMomentCacheEnabled(true);
        const before = { ...FACE_MOMENT_CACHE_STATS };
        [...mesh.faces.values()].forEach((f, i) => close(computeFaceMoments(mesh, f, o), fresh[i], 1e-11));
        const copy = new HalfEdgeMesh();
        meshFromJSON(copy, meshToJSON(mesh));
        const misses = FACE_MOMENT_CACHE_STATS.misses;
        [...copy.faces.values()].forEach((f, i) => close(computeFaceMoments(copy, f, o), fresh[i], 1e-11));
        expect(FACE_MOMENT_CACHE_STATS.misses).toBe(misses);
        expect(FACE_MOMENT_CACHE_STATS.hits - before.hits).toBeGreaterThanOrEqual(mesh.faces.size);
    });

    it('measures again when a face changes', () => {
        const mesh = solid();
        const o = new Vector3();
        for (const f of mesh.faces.values()) computeFaceMoments(mesh, f, o);
        for (const v of mesh.vertices.values()) v.position.z += v.position.z > 3 ? 1 : 0;
        const misses = FACE_MOMENT_CACHE_STATS.misses;
        for (const f of mesh.faces.values()) computeFaceMoments(mesh, f, o);
        expect(FACE_MOMENT_CACHE_STATS.misses).toBeGreaterThan(misses);
    });

    it('keeps a face whose key runs past the face-model key\'s length cap, and reads every value of it', () => {
        // A trimmed patch read from a file can carry a key of more than
        // 50,000 values; such a face was measured afresh at every read.
        const mesh = solid();
        const face = [...mesh.faces.values()].find((f) => f.surface.kind === 'planar')!;
        const payload = new Float64Array(60_000);
        face.surface = { ...face.surface, samples: payload } as unknown as typeof face.surface;
        const o = new Vector3(1, 1, 1);
        const before = { ...FACE_MOMENT_CACHE_STATS };
        const first = computeFaceMoments(mesh, face, o);
        expect(computeFaceMoments(mesh, face, o)).toEqual(first);
        expect(FACE_MOMENT_CACHE_STATS.uncacheable).toBe(before.uncacheable);
        expect(FACE_MOMENT_CACHE_STATS.misses - before.misses).toBe(1);
        expect(FACE_MOMENT_CACHE_STATS.hits - before.hits).toBe(1);
        payload[59_999] = 1;
        computeFaceMoments(mesh, face, o);
        expect(FACE_MOMENT_CACHE_STATS.misses - before.misses).toBe(2);
    });

    it('reads a curved shell\'s volume off its faces\' moments, the same for a copy: πR²H', () => {
        const mesh = solid();
        const v = computeSignedVolume(mesh);
        expect(Math.abs(v - Math.PI * 4 * 5)).toBeLessThan(2e-3 * Math.PI * 4 * 5);
        const copy = new HalfEdgeMesh();
        meshFromJSON(copy, meshToJSON(mesh));
        expect(computeSignedVolume(copy)).toBe(v);
    });
});
