/**
 * An edge cut where a ruled wall beside it has it as a rail: the cut runs
 * down the wall's ruling, and both pieces are ruled quads on the surface
 * the wall was (`RulingCut.ts`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { circle, cuboid, startOf } from './ImprintMonogon.testutil';
import { subRegionOffset } from './SubRegionExtrude';
import { cutAlongRuling, nearestParamOnHalfEdge, planRulingCut } from './RulingCut';
import { bulgedBox } from './BendResolve.testutil';
import { FRAMES, P } from './PlaneResolve.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

/** A 4 × 4 × 2 block, top at z = 0, with a round pocket of radius 1, depth ½. */
function pocketed() {
    const { mesh, top } = cuboid();
    const arc = circle(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
    mesh.imprintMonogon(top, startOf(arc), arc, { kind: 'planar' });
    subRegionOffset(mesh, top, top.innerLoops[0], -0.5);
    return { mesh, top };
}

const ruledWalls = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].filter((f) => f.surface.kind === 'ruled'
    && mesh.getFaceHalfEdges(f).some((h) => h.curve.type === 'arc'));

describe('a cut down a ruling', () => {
    it('a round pocket\'s rim cut at three points: four ruled pieces, the floor and the volume as they were', () => {
        const { mesh, top } = pocketed();
        const before = computeSignedVolume(mesh);
        for (const p of [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(-1, 0, 0)]) {
            const h = mesh.getFaceHalfEdges(top, 0).find((e) => nearestParamOnHalfEdge(e, p).distance < 1e-9
                && e.vertex.position.distanceTo(p) > 1e-9 && e.twin!.vertex.position.distanceTo(p) > 1e-9)!;
            const steps = planRulingCut(mesh, h, p);
            expect(steps).toHaveLength(1);
            const v = cutAlongRuling(mesh, h, p, steps!);
            expect(v.position.distanceTo(p)).toBeLessThan(1e-12);
            // The cut reaches the floor straight below.
            expect([...mesh.vertices.values()].some((u) => u.position.distanceTo(p.clone().setZ(-0.5)) < 1e-9)).toBe(true);
        }
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(ruledWalls(mesh)).toHaveLength(4);
        expect(computeSignedVolume(mesh)).toBeCloseTo(before, 3);
    });

    for (const f of FRAMES) {
        it(`a half cylinder's top rim cut at its middle: two quarter walls (${f.name})`, () => {
            const mesh = bulgedBox(f);
            const before = computeSignedVolume(mesh);
            const p = P(f, 2, 0, 1);
            // The top's arc: the half cylinder's wall is on its other side.
            const h = [...mesh.halfEdges.values()].find((e) => e.curve.type === 'arc'
                && nearestParamOnHalfEdge(e, p).distance < 1e-9 * f.s
                && !!e.face && mesh.getFaceHalfEdges(e.face).some((g) => g.curve.type === 'line' && g.twin?.face?.surface.kind === 'ruled'
                    && mesh.getFaceVertices(e.face!).length === 4)
                && mesh.getFaceVertices(e.face).every((v) => v.position.distanceTo(P(f, 0, 0, 1)) < 3 * f.s
                    && Math.abs(v.position.clone().sub(P(f, 0, 0, 1)).dot(P(f, 0, 0, 1).sub(P(f, 0, 0, 0)))) < 1e-9 * f.s ** 2))!;
            const steps = planRulingCut(mesh, h, p);
            expect(steps).toHaveLength(1);
            cutAlongRuling(mesh, h, p, steps!);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(ruledWalls(mesh).filter((g) => mesh.getFaceHalfEdges(g).filter((e) => e.curve.type === 'arc').length === 2)).toHaveLength(2);
            expect(computeSignedVolume(mesh) / before).toBeCloseTo(1, 4);
        });
    }

    it('a curved wall that does not have the edge as a rail is refused', () => {
        const { mesh, top } = pocketed();
        const rim = mesh.getFaceHalfEdges(top, 0)[0];
        const wall = rim.twin!.face!;
        const seam = mesh.getFaceHalfEdges(wall).filter((h) => h.curve.type === 'line');
        wall.surface = { kind: 'ruled', railA: seam[0], railB: seam[1] };
        expect(planRulingCut(mesh, rim, new Vector3(1, 0, 0))).toBeNull();
    });
});
