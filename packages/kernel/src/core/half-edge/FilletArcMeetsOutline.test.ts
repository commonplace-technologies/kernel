/**
 * A corner fillet whose arc would cross the face's own free outline is
 * refused before any edit (`filletArcMeetsOutline`, read by
 * `planFilletCorner`); before, the arc's draw split that side and the wing
 * trim deleted most of the face (or, with a crossing thinner than rule 8g's
 * band, left half-edges on none of the face's loops: fuzz hunt bucket
 * 0886239d13, whose guard replays that case).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { filletCorner } from './FilletCorner';
import '../arrangement/ArrangementFaceSync';

/** A dart: corner at the origin, legs 4 long on +x and +y, its reflex corner at (d, d). */
function dart(d: number) {
    const mesh = new HalfEdgeMesh();
    const p = [[0, 0], [4, 0], [d, d], [0, 4]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(p[i], p[(i + 1) % 4]);
    return { mesh, a: mesh.findHalfEdge(p[0], p[1])!, b: mesh.findHalfEdge(p[3], p[0])! };
}

describe('filletArcMeetsOutline', () => {
    it('refuses a radius whose arc passes beyond the reflex corner across both far sides', () => {
        // Radius 1: the arc's middle is (0.293, 0.293), past the reflex corner (0.25, 0.25).
        const { mesh, a, b } = dart(0.25);
        expect(mesh.faces.size).toBe(1);
        const before = JSON.stringify(mesh.toJSON());
        const r = filletCorner(mesh, a, b, 1);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toBe('invalid-geometry');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('still rounds the same corner at a radius whose arc stays inside', () => {
        const { mesh, a, b } = dart(0.25);
        const r = filletCorner(mesh, a, b, 0.5);
        expect(r.ok).toBe(true);
        expect(mesh.faces.size).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
