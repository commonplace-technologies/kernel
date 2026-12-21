/**
 * Found by fuzzing (2026-11-24): a box standing on a revolved
 * circle (a three-quarter torus, its tube's top circle at z = 1.5) touches
 * it along a stretch of that circle, where the tube's patches meet. The
 * shells' join took straight edges only, so the exact engine refused
 * (`sew:more-than-two-uses`) and the BSP fallback, whose faceted tube
 * touches the box only at its vertices, refused the clean operands as a
 * numerical failure. The union joined the two solids on that arc as two
 * uses of one edge until 2026-12-19; since then solids that only touch
 * along an edge stay apart (ADR-110 as amended), each with its own arc.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext, MeshHistory } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { drawCircle } from './circleVerb';
import { revolveVerb } from './revolveVerb';
import { cuboid } from './cuboidVerb';
import { unite } from './combineVerb';

type P = [number, number, number];

describe('Unite a box standing on a torus along its top circle (a fuzz find)', () => {
    it('keeps them apart along the arc they touch on, each with its own copy', async () => {
        await loadKernel();
        // The tube: a circle of radius 0.75 about (1.75, 0, 0.75), turned 270° about z.
        const tube = new HalfEdgeMesh();
        const drawn = await drawCircle(meshVerbContext(tube), { center: [1.75, 0, 0.75], radius: 0.75, normal: [0, 1, 0] });
        const profile = drawn.created.faces[0];
        expect(drawn.ok && profile).toBeTruthy();
        const revolved = await revolveVerb(meshVerbContext(tube), {
            profile: { kind: 'face', faceId: profile },
            axis: { from: [0, 0, 0], to: [0, 0, 1] },
            degrees: 270,
        });
        expect(revolved.ok).toBe(true);
        // A box turned 30°, its floor on z = 1.5 and across the circle r = 1.75.
        const box = new HalfEdgeMesh();
        const x = new Vector3(Math.cos(Math.PI / 6), Math.sin(Math.PI / 6), 0).multiplyScalar(2);
        const y = new Vector3(-Math.sin(Math.PI / 6), Math.cos(Math.PI / 6), 0).multiplyScalar(1.5);
        const o = new Vector3(0, 0.5, 1.5);
        const corners = [o, o.clone().add(x), o.clone().add(x).add(y), o.clone().add(y)].map((v) => v.toArray() as P);
        expect((await cuboid(meshVerbContext(box), { base: { shape: 'rectangle', corners: corners as [P, P, P, P] }, height: 0.5 })).ok).toBe(true);
        const want = (computeMassProperties(box).volume ?? NaN) + (computeMassProperties(tube).volume ?? NaN);

        const result = await unite(meshVerbContext(box, new MeshHistory()), { other: tube });
        expect(result.error?.code ?? 'ok').toBe('ok');
        expect(validateMesh(box, '+1', { expectClosed: true })).toEqual([]);
        expect((computeMassProperties(box).volume ?? NaN) / want).toBeCloseTo(1, 6);
        expect([...box.halfEdges.values()].filter((h) => h.radialNext)).toEqual([]);
        expect(computeMassProperties(box).shells.length).toBe(2);
    });
});
