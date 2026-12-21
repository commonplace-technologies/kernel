/**
 * A face whose every vertex takes a Move is moved whole: the Move carries
 * its curves and the surface it holds by value (`CarryTransform`), so the
 * ADR-043 analysis does not examine it. Found by ADR-106 Phase 5: a
 * rigid Move of a solid whose walls a Boolean left `trimmed-rail` was
 * parked behind the confirmation dialog, because each wall's moved
 * vertices were judged against the wall's surface where it was.
 *
 * Controls: the same face with one vertex moved is still examined, and a
 * decal (a `host-patch`) moved without its wall still is, since it would
 * leave the surface it lies on.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { analyzeVertexMoveInvariants } from './analyzeVertexMoveInvariants';
import { intersectionSheet, tiltedPlace } from './SurfaceIntersectionEdge.testutil';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { cylinderWall } from '../bsp/TessellationGateway.hostPatch.testutil';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

const FRAMES = [
    { name: 'axis-aligned', place: tiltedPlace(1, 0, new Vector3()), k: 1 },
    { name: 'building scale, rotated, off-origin', place: tiltedPlace(25, 1.9, new Vector3(300, -200, 40)), k: 25 },
];

describe.each(FRAMES)('ADR-043 analysis of a Move — $name', ({ place, k }) => {
    it('two trimmed-rail faces moved whole: nothing to confirm', () => {
        const { mesh } = intersectionSheet(place);
        const all = [...mesh.vertices.keys()];
        expect(analyzeVertexMoveInvariants(mesh, all, new Vector3(3, -1, 2).multiplyScalar(k))).toBeNull();
    });

    it('one of their vertices moved alone: still examined', () => {
        const { mesh, faceA } = intersectionSheet(place);
        const corner = mesh.getFaceVertices(faceA, 'outer').find((v) =>
            mesh.getFaceVertices(faceA, 'outer').filter((w) => w === v).length === 1)!;
        const outcome = analyzeVertexMoveInvariants(mesh, [corner.id], new Vector3(0, 0, 0.5).multiplyScalar(k));
        expect(outcome).not.toBeNull();
        expect(outcome!.faces.map((f) => f.faceId)).toContain(faceA.id);
    });
});

describe('ADR-043 analysis of a Move — a decal moved without its wall', () => {
    it('is still examined: it would leave the surface it lies on', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        const { disc } = imprintDevelopedCircle(w.mesh, w.host, [0.3, 0.5], 1.5);
        const rim = w.mesh.getFaceVertices(disc, 'outer').map((v) => v.id);
        expect(rim).toHaveLength(1);
        const outcome = analyzeVertexMoveInvariants(w.mesh, rim, new Vector3(0, 0, 0.5));
        expect(outcome).not.toBeNull();
        expect(outcome!.faces.map((f) => f.faceId)).toContain(disc.id);
    });
});
