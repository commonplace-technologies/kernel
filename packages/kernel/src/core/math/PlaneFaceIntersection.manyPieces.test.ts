/**
 * ADR-108 K3.1: a plane against a patch face of many pieces in one row
 * (`PlaneMarchWindow.marchGrids`). The march's grid is shared out between
 * `u` and `v` as the pieces are: a square grid of 16 or 32 cells a side
 * over a thread's flank (321 pieces along its turns, one across) read
 * several turns per cell, stepped over most of the turns a box's side
 * crossed, and the two coarse grids agreed on what both missed (ABC
 * 00068663, subtract-box#0: 8 sections where there are 56). Here a helical
 * strip of 30 turns, eight pieces a turn: a plane square to `x` crosses
 * every turn once, where the strip comes out past it.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addHelicalStrip } from '../half-edge/HelicalStrip.testutil';
import { intersectPlaneFace } from './PlaneFaceIntersection';

describe('a plane against a strip of many pieces in one row', () => {
    const turns = 30;
    const mesh = new HalfEdgeMesh();
    const face = addHelicalStrip(mesh, { turns, pitch: 0.1, z0: 0, r0: 0.8, r1: 1, phase: Math.PI });

    for (const x of [0.9, 0.97]) {
        it(`finds the section through every turn (x = ${x})`, () => {
            const res = intersectPlaneFace({ point: new Vector3(x, 0, 0), normal: new Vector3(1, 0, 0) }, face, { faces: mesh.faces });
            if (res.kind !== 'intersection') throw new Error(res.kind);
            expect(res.curves).toHaveLength(turns);
            expect(res.certified).toBe(true);
            for (const c of res.curves) {
                for (let i = 0; i <= 8; i++) expect(Math.abs(c.point(i / 8).x - x)).toBeLessThan(1e-9);
            }
        });
    }
});
