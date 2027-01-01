/**
 * Hidden-line removal behind a concave planar face.
 *
 * The pass takes its occluders from `halfEdgeToMeshGL`. While that
 * converter fanned a concave face from its first corner, the fan's
 * triangles covered ground outside the face (a U plate's slot), and a
 * reversed fan triangle is re-wound and occludes like any other. Lines
 * seen through the slot were drawn hidden. The pass's own polygon fan
 * (`Occluders.addPolygon`) was never at fault: it only receives a
 * triangle, or a triangle clipped by half-planes, which is convex.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';

import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from '../../half-edge/CuboidBuilder';
import { FRAMES, U_FOOTPRINT } from '../../half-edge/ConcavePrismFixtures.testutil';
import { projectionPlaneFrame } from './ProjectionPlaneFrame';
import { projectMeshesToPlane, type ProjectableMeshItem, type ProjectedEntity } from './ProjectedEntities';
import type { CutConvention } from './CutConventions';
import { buildVisibilityTester } from './HiddenLine';

const HALFSPACE: CutConvention = { kind: 'halfspace' };

/** A U plate standing in the plane y = 0 (footprint in x, z), 0.2 thick. */
function uPlate(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, U_FOOTPRINT.map(([x, z]) => new Vector3(x, 0, z)), 0.2);
    return mesh;
}

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(...min), max: new Vector3(...max) });
    return mesh;
}

describe('hidden-line removal behind a concave face', () => {
    for (const frame of FRAMES) {
        it(`a U plate's slot is see-through, its base is not: ${frame.name}`, () => {
            const world = frame.matrix.clone().multiply(new Matrix4().makeScale(frame.scale, frame.scale, frame.scale));
            const at = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(world).toArray();
            // Looking along the plate's +y, straight at its face.
            const camera = projectionPlaneFrame({
                position: at(1.5, -10, 1.5),
                lookAt: at(1.5, -5, 1.5),
                up: new Vector3(0, 0, 1).transformDirection(world).toArray(),
            });

            const plate = uPlate();
            // Behind the slot (x 1..2, z 1..3) and behind the base (z 0..1).
            const behindSlot = box([1.2, 3, 1.5], [1.8, 4, 2.5]);
            const behindBase = box([1.2, 3, 0.2], [1.8, 4, 0.8]);
            const items: ProjectableMeshItem[] = [plate, behindSlot, behindBase]
                .map((mesh) => ({ mesh, worldMatrix: world }));

            const build = buildVisibilityTester;
            const entities = projectMeshesToPlane(items, camera, HALFSPACE, build(items, camera, HALFSPACE, [], []));
            const edgesOf = (mesh: HalfEdgeMesh): ProjectedEntity[] =>
                entities.filter((e) => e.kind === 'edge' && mesh.halfEdges.has(e.sourceId));

            const slotEdges = edgesOf(behindSlot);
            expect(slotEdges.length).toBeGreaterThan(0);
            expect(slotEdges.filter((e) => e.cutClass === 'occluded')).toHaveLength(0);

            const baseEdges = edgesOf(behindBase);
            expect(baseEdges.length).toBeGreaterThan(0);
            expect(baseEdges.every((e) => e.cutClass === 'occluded')).toBe(true);
        });
    }
});
