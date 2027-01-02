/**
 * `SelfCrossing.ts` at survey coordinates: a part drawn in millimeters at
 * a UTM site, about 4.4e9 from the origin. What crosses itself there is
 * still found where it crosses; what does not (the shared edges of faces
 * meeting at a shallow angle, traced only to the coordinates' rounding,
 * `TraceSlack.ts`) is not. The sweep and loft cases of the verb fuzzer's
 * survey run are in `tests/core/tests/fuzz/verb-soak/selfCrossingSurvey.test.ts`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { loadCommitImprint } from './CommitImprintCore';
import { findSelfCrossings } from './SelfCrossing';
import { loftFaceToProfile } from './Loft';
import { sweepProfileAlongPath } from './Sweep';
import { validateMesh } from './MeshValidator';
import { handFace, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { toLocal } from './MeshCheck.testutil';

const T = 600_000;
beforeAll(async () => { await loadCommitImprint(); }, T);

const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** Millimeters, turned about a skew axis, at a UTM site in millimeters. */
const SURVEY: Frame = (() => {
    const q = new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 0.9);
    const m = new Matrix4().compose(new Vector3(), q, new Vector3(1, 1, 1));
    const at = new Vector3(487_312_000, 4_398_655_000, 1_609_000);
    return { name: 'survey', k: 1000, map: (p) => p.clone().multiplyScalar(1000).applyMatrix4(m).add(at), dir: (d) => d.clone().applyQuaternion(q) };
})();

function flat(mesh: HalfEdgeMesh, pts: Vector3[]): Face {
    return handFace(mesh, pts.map((p) => SURVEY.map(p)), () => ({ kind: 'planar' }));
}

describe('SelfCrossing at survey coordinates', () => {
    it('a loft whose corners pair the wrong way round: both crossings found on its symmetry plane', () => {
        const mesh = new HalfEdgeMesh();
        const src = flat(mesh, [v3(-1, -1, -1), v3(1, -1, -1), v3(1, 1, -1), v3(-1, 1, -1)]);
        const loop = mesh.getFaceVertices(src).map((v) => toLocal(SURVEY, v.position));
        loftFaceToProfile(mesh, src, [loop[0], loop[3], loop[2], loop[1]].map((p) => SURVEY.map(p.clone().setZ(1))));
        const found = findSelfCrossings(mesh, [...mesh.faces.values()]);
        expect(found).toHaveLength(2);
        const across = (p: Vector3) => (loop[2].x - loop[0].x) * (p.y - loop[0].y) - (loop[2].y - loop[0].y) * (p.x - loop[0].x);
        for (const c of found) {
            expect(c.kind).toBe('crossing');
            const p = toLocal(SURVEY, c.at);
            // Within a micrometer, in the loft's unit (a meter here).
            expect(Math.abs(across(p))).toBeLessThan(1e-6);
            expect(Math.abs(p.z)).toBeLessThan(1e-6);
        }
    }, T);

    it('a sweep round a U-turn narrower than its profile: its crossings found', () => {
        const mesh = new HalfEdgeMesh();
        const prof = flat(mesh, [v3(-1, -1, 0), v3(1, -1, 0), v3(1, 1, 0), v3(-1, 1, 0)]);
        const a = mesh.addVertex(SURVEY.map(v3(0, 0, 0)));
        const b = mesh.makeEdgeVertex(a, SURVEY.map(v3(0, 0, 10)));
        const c = mesh.makeEdgeVertex(b.vertex, SURVEY.map(v3(1, 0, 10)));
        const d = mesh.makeEdgeVertex(c.vertex, SURVEY.map(v3(1, 0, 0)));
        const before = new Set(mesh.faces.keys());
        sweepProfileAlongPath(mesh, prof, [b.edge, c.edge, d.edge], { tightPath: 'one-shell' });
        expect(validateMesh(mesh, '+1')).toEqual([]);
        const made = [...mesh.faces.values()].filter((x) => !before.has(x.id) || x.id === prof.id);
        const found = findSelfCrossings(mesh, made);
        expect(found.length).toBeGreaterThan(0);
        expect(found.every((x) => x.closed)).toBe(true);
    }, T);

    it('controls: a plain loft and a loft turned a little (faces meeting at shallow angles) find nothing', () => {
        for (const turn of [0, 0.05]) {
            const mesh = new HalfEdgeMesh();
            const src = flat(mesh, [v3(-3, -2.5, 0), v3(3, -2.5, 0), v3(3, 2.5, 0), v3(-3, 2.5, 0)]);
            const loop = mesh.getFaceVertices(src).map((v) => toLocal(SURVEY, v.position));
            const c = Math.cos(turn), s = Math.sin(turn);
            loftFaceToProfile(mesh, src, loop.map((p) => SURVEY.map(v3(c * p.x - s * p.y + 1, s * p.x + c * p.y - 2, 4))));
            expect(findSelfCrossings(mesh, [...mesh.faces.values()])).toEqual([]);
        }
    }, T);
});
