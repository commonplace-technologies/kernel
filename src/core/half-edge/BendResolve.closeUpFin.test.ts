/**
 * ADR-100 Phase 3 (Q4) at a corner with a second use (ADR-110): a box
 * corner on the upright a fin stands on, moved onto the fin's own corner
 * beside it, closes the fin's edge between them. The edge welds as it does
 * on a lone sheet: the fin becomes a triangle, the corner keeps
 * both its fans and the upright its ring of three. Before 2026-11-29 the
 * weld was refused edge-collapses, because the kept corner has two fans.
 */
import { describe, expect, it } from 'vitest';
import { validateMesh } from './MeshValidator';
import { RADIAL_FRAMES, at } from './RadialFixtures.testutil';
import { MeshHistory } from '../commands/MeshHistory';
import { box, drawFin, finCorners } from './DrawnFin.testutil';
import { collectRadialRing, collectVertexFans } from './RadialRingCore';
import { resolveMoveBend } from './BendResolve';
import { applyBendEdits } from './BendEdits';

const EVERY_RULE = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
    checkRadialRing: true,
    checkComplexCounts: true,
} as const;

describe('a box corner moved onto the corner of the fin standing on it welds', () => {
    for (const [name, f] of Object.entries(RADIAL_FRAMES)) {
        it(name, () => {
            const mesh = box(f);
            const c = finCorners(f, 0, 2);
            drawFin(mesh, new MeshHistory(), c, [0, 1, 2, 3]);
            const tol = 1e-9 * f.s;
            const top = mesh.findVertexAt(c[1], tol)!;
            const finTop = mesh.findVertexAt(c[2], tol)!;
            const fin = [...mesh.faces.values()].find((x) => mesh.getFaceVertices(x).includes(finTop))!;
            const pristine = JSON.stringify(mesh.toJSON());
            const vertexCount = mesh.vertices.size;

            const delta = c[2].clone().sub(c[1]);
            // Move's default answer to a bend (ADR-100 D6): the box's faces twist.
            const r = resolveMoveBend(mesh, [top.id], delta, { mode: 'twist' });
            expect(JSON.stringify(mesh.toJSON())).toBe(pristine);
            expect(r.kind).toBe('translate');
            if (r.kind !== 'translate') return;
            expect(r.welds).toEqual([{ keepId: top.id, dropId: finTop.id }]);

            applyBendEdits(mesh, r);
            top.position.add(delta);
            expect(mesh.vertices.size).toBe(vertexCount - 1);
            expect(mesh.vertices.has(finTop.id)).toBe(false);
            expect(mesh.faces.size).toBe(7);
            expect(mesh.getFaceVertices(fin, 'outer')).toHaveLength(3);
            expect(mesh.getFaceVertices(fin, 'outer')).toContain(top);
            expect(collectVertexFans(top, mesh.loopWalkBound(), 'test')).toHaveLength(2);
            expect(collectRadialRing(mesh.findHalfEdge(mesh.findVertexAt(c[0], tol)!, top)!, mesh.loopWalkBound(), 'test')).toHaveLength(3);
            expect(top.position.distanceTo(at(f, 2, 2, 2).add(delta))).toBeLessThan(tol);
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });
    }
});
