/**
 * Fold with a material's smallest bend radius (`minBendRadius`): a bend
 * tighter than the material allows about its axis is reported in
 * `tightBends`, and the fold is made all the same.
 */
import { describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { fold } from './foldVerb';
import { kernelQuery } from '../half-edge/KernelQuery';
import { activeMesh } from './VerbCore';
// (Loads the arrangement: a loop the edge closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

/** A 2 × 1 strip with one crease across it at x = 1 (its axis along y). */
function stripDoc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh; crease: string } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const vs: Vertex[] = [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    vs.forEach((v, i) => mesh.makeFaceEdge(v, vs[(i + 1) % vs.length]));
    const h = mesh.makeFaceEdge(vs[1], vs[4]);
    return { ctx, mesh, crease: kernelQuery(mesh)!.edgeIdOf(h.id) ?? h.id };
}

const minBendRadius = { axisAlongGrain: 0.004, axisAcrossGrain: 0.02 };

describe('fold: tight bends against the material (minBendRadius)', () => {
    it('reads the limit about the crease\'s axis from the grain, the stricter without one', async () => {
        const cases: [[number, number, number] | undefined, boolean, number][] = [
            // Grain along x: the crease's axis (along y) is across it.
            [[1, 0, 0], true, 0.02],
            // Grain along y: the axis is along it, and 5 mm is gentler than 4 mm.
            [[0, 1, 0], false, 0.004],
            // No grain: the stricter radius.
            [undefined, true, 0.02],
        ];
        for (const [grain, tight, min] of cases) {
            const { ctx, mesh, crease } = stripDoc();
            const r = await fold(ctx, {
                faceIds: [...mesh.faces.keys()],
                angles: [{ edgeId: crease, degrees: 90 }],
                material: { thickness: 0.01, side: 'front', radius: 0.005, minBendRadius },
                ...(grain ? { grain } : {}),
            });
            expect(r.ok, String(grain)).toBe(true);
            if (!r.ok) continue;
            expect(r.value.outcome).toBe('reached');
            if (tight) {
                expect(r.value.tightBends).toHaveLength(1);
                expect(r.value.tightBends![0]).toMatchObject({ edgeId: crease, radius: 0.005 });
                expect(r.value.tightBends![0].minBendRadius).toBeCloseTo(min, 12);
            } else {
                expect(r.value.tightBends).toEqual([]);
            }
        }
    });

    it('blends the two radii by cos² and sin² of the angle to the grain', async () => {
        const { ctx, mesh, crease } = stripDoc();
        // Grain at 45° to the crease: halfway, 0.012.
        const r = await fold(ctx, {
            faceIds: [...mesh.faces.keys()],
            angles: [{ edgeId: crease, degrees: 60 }],
            material: { thickness: 0.01, side: 'front', radius: 0.005, minBendRadius },
            grain: [1, 1, 0],
        });
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.value.tightBends![0].minBendRadius).toBeCloseTo(0.012, 12);
    });

    it('reports nothing for a hinge, and leaves tightBends out for a material with no limit', async () => {
        const base = { thickness: 0.01, side: 'front' as const, radius: 0.001 };
        const hinge = stripDoc();
        const hinged = await fold(hinge.ctx, { faceIds: [...hinge.mesh.faces.keys()], angles: [{ edgeId: hinge.crease, degrees: 90 }], material: { ...base, joint: 'hinge', minBendRadius } });
        expect(hinged.ok).toBe(true);
        if (hinged.ok) expect(hinged.value.tightBends).toEqual([]);
        const none = stripDoc();
        const plain = await fold(none.ctx, { faceIds: [...none.mesh.faces.keys()], angles: [{ edgeId: none.crease, degrees: 90 }], material: base });
        expect(plain.ok).toBe(true);
        if (plain.ok) expect('tightBends' in plain.value).toBe(false);
    });
});
