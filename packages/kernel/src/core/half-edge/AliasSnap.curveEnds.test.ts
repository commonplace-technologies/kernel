/**
 * The alias snap leaves the ends of a curved edge where they are. A
 * vertex of a class face that also ends an arc on another face, moved
 * onto the class plane, leaves the arc off it: the solid is no longer
 * closed, and the Boolean after the snap refuses (DeepCAD 0090-00903160,
 * the third extrude's join). Faces with a curved edge of their own were
 * already kept still; an end shared with one is kept still the same way.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { snapAliasedFaces } from './AliasSnap';
import { validateMesh } from './MeshValidator';
import { loadKernel } from '../kernelLoad';
import { loadExactBooleanEngine, meshUnion } from '../bsp/MeshBoolean';
import fixture from './AliasSnap.curveEnds.fixture.json';

beforeAll(async () => {
    await loadKernel();
    await loadExactBooleanEngine();
});

function load(json: unknown): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    m.fromJSON(json as never);
    return m;
}

describe('the alias snap and curved edges', () => {
    it('moves no end of a curved edge', () => {
        const m = load(fixture.target);
        const ends = new Map<string, [number, number, number]>();
        for (const h of m.halfEdges.values()) {
            if (!h.curve || h.curve.type === 'line') continue;
            for (const v of [h.vertex, h.twin?.vertex]) if (v) ends.set(v.id, v.position.toArray() as [number, number, number]);
        }
        expect(ends.size).toBeGreaterThan(0);
        snapAliasedFaces(m);
        for (const [id, p] of ends) expect(m.vertices.get(id)!.position.toArray()).toEqual(p);
        expect(validateMesh(m, '+1', { expectClosed: true })).toEqual([]);
    });

    it('leaves the join of the third extrude to the Boolean, which answers', () => {
        const target = load(fixture.target), other = load(fixture.other);
        snapAliasedFaces(target);
        const r = meshUnion(target, other, { exactFirst: true });
        expect(r.ok).toBe(true);
    });
});
