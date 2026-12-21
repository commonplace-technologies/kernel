/**
 * Fit Courses takes the skin out when its courses replace it: the skin's faces and what only they use, never a
 * neighbor that shares a corner or an edge with it. It deleted every
 * vertex of the skin, which cascaded into every edge at those corners and
 * left a neighbor sharing an edge with no outer loop.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../commands/MeshHistory';
import { curvedWallSkin } from '../analysis/courses/CourseFit.skins.testutil';
import { fitCoursesVerb } from './fitCoursesVerb';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

describe('Fit Courses replacing its skin', () => {
    it('keeps a flat face that shares the skin\'s bottom edge, and the corners and edges it uses', async () => {
        const mesh = new HalfEdgeMesh();
        const skin = curvedWallSkin(mesh, 0, 10, 10, 0);
        // A floor sector under the wall: its arc is the skin's bottom edge.
        const low = mesh.getFaceVertices(skin).filter((v) => Math.abs(v.position.z) < 1e-9);
        expect(low).toHaveLength(2);
        const o = mesh.addVertex(new Vector3(0, 0, 0));
        mesh.makeFaceEdge(low[0], o);
        mesh.makeFaceEdge(o, low[1]);
        const floor = [...mesh.faces.values()].find((f) => f !== skin)!;
        expect(floor.surface.kind).toBe('planar');
        const floorCorners = mesh.getFaceVertices(floor).map((v) => v.id).sort();

        const res = await fitCoursesVerb(meshVerbContext(mesh), { faceIds: [skin.id], bound: 0.01 });
        expect(res.error).toBeUndefined();
        expect(mesh.faces.has(skin.id)).toBe(false);
        expect(mesh.faces.has(floor.id)).toBe(true);
        expect(mesh.getFaceVertices(floor).map((v) => v.id).sort()).toEqual(floorCorners);
        // The skin's top corners and edges, used by nothing else, are gone with it.
        const courseFaces = new Set(res.value!.courses.flatMap((c) => c.faceIds));
        for (const f of mesh.faces.values()) expect(f === floor || courseFaces.has(f.id)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    }, 60_000);

    it('keeps the skin, and every neighbor, with keepSkin', async () => {
        const mesh = new HalfEdgeMesh();
        const skin = curvedWallSkin(mesh, 0, 10, 10, 0);
        const res = await fitCoursesVerb(meshVerbContext(mesh), { faceIds: [skin.id], bound: 0.01, keepSkin: true });
        expect(res.error).toBeUndefined();
        expect(mesh.faces.has(skin.id)).toBe(true);
    }, 60_000);
});
