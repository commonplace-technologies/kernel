/**
 * A plane along a round wall whose two rims are not quite one above the other,
 * as in a file (ABC-0007 00077020, a hole whose rims lie 2e-11 off each
 * other): each ruling leaves the plane by a hair over the tolerance. The
 * section is still that ruling. It was left out, and the Boolean had a hole
 * crossed once by a flat face that runs right through it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadKernel } from '../kernelLoad';
import { arcJSON } from '../scene/RoundPart';
import { Vector3 } from './linear';
import { intersectPlaneFace } from './PlaneFaceIntersection';

beforeAll(async () => { await loadKernel(); });

describe('a plane along the rulings of a round wall', () => {
    it.each([[0], [5e-11]])('finds both, the rims %s apart', (off) => {
        const mesh = new HalfEdgeMesh(), up = new Vector3(0, 0, 1), at = [new Vector3(1, 0, 0), new Vector3(-1, 0, 0), new Vector3(0, -1, 0)];
        addCurvedPolygonPrismShell(mesh, at, [arcJSON(new Vector3(), up, at[0], at[1], 1), { type: 'line' }, { type: 'line' }], 1);
        const wall = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).filter((h) => h.curve.type === 'arc').length === 2)!;
        const rim = mesh.getFaceHalfEdges(wall).find((h) => h.curve.type === 'arc' && h.vertex.position.z > 0.5)!;
        for (const v of [rim.vertex, rim.twin!.vertex]) v.position.y += off;
        if (rim.curve.type === 'arc') rim.curve = rim.twin!.curve = { ...rim.curve, center: rim.curve.center.clone().add(new Vector3(0, off, 0)) };
        // The plane y = 0.5 runs along the wall's rulings at x = ±√0.75.
        const cut = intersectPlaneFace({ point: new Vector3(0, 0.5, 0), normal: new Vector3(0, 1, 0) }, wall, { faces: mesh.faces, tol: 1e-11 });
        if (cut.kind !== 'intersection') throw new Error(cut.message);
        const found = cut.curves.map((c) => [c.kind, c.point(0.5).x, Math.abs(c.point(1).z - c.point(0).z)] as const).sort((p, q) => p[1] - q[1]);
        expect(found).toEqual([-1, 1].map((way) => ['ruling', expect.closeTo(way * Math.sqrt(0.75), 9), expect.closeTo(1, 9)]));
    });
});
