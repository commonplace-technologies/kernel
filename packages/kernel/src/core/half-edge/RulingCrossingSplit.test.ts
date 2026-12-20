/**
 * ADR-108 Layer 4 — an open skin whose rulings cross is cut along a ruling
 * between the rulings that meet (`RulingCrossingSplit.ts`), and its pieces
 * where they cross (ADR-108 D8): nothing is left crossing itself, the
 * pieces are the face's surface (the same area), and every piece is
 * valid. Where the surface is singular inside the face (a crossing that
 * ends at a pinch point; every ruling through one point,
 * `SelfCrossing.test.ts`) it is reported as before, untouched.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { loadCommitImprint } from './CommitImprintCore';
import { findSelfCrossings, resolveSelfCrossings } from './SelfCrossing';
import { validateMesh } from './MeshValidator';
import { faceFillTriangles } from './FaceFillTriangles';
import { FRAMES, type Frame } from '../math/CurveSurfaceIntersection.testutil';

beforeAll(async () => {
    await loadCommitImprint();
});

/**
 * A skin between two cubic rails over one looped center curve (in z = 0,
 * crossing itself at u ≈ 0.17 and 0.83), each ruling a unit rise leaning
 * from −0.3 to 0.3 in x along it: `paired` the rails run the same way
 * (rulings 0.17 and 0.83 meet, a crossing curve between two sheets);
 * otherwise rail B runs back (ruling u meets ruling 1 − u, the crossing
 * ending at a pinch point on ruling ½).
 */
function loopSkin(mesh: HalfEdgeMesh, f: Frame, paired: boolean): Face {
    const P = [[0, 0], [3, 2.5], [-1, 2.5], [2, 0]];
    const dx = [-0.3, -0.1, 0.1, 0.3];
    const rail = (side: number) => P.map(([x, y], k) => f.map(new Vector3(x + side * dx[k] / 2, y, side / 2))) as [Vector3, Vector3, Vector3, Vector3];
    const A = rail(-1), B = rail(1);
    const a0 = mesh.addVertex(A[0].clone()), a1 = mesh.addVertex(A[3].clone());
    const b0 = mesh.addVertex(B[0].clone()), b1 = mesh.addVertex(B[3].clone());
    const ra = mesh.makeBezierEdge(a0, a1, { type: 'bezier-cubic', controls: A }, true);
    const rb = mesh.makeBezierEdge(b0, b1, { type: 'bezier-cubic', controls: B }, true);
    const ending = (h: HalfEdge, v: typeof a1) => (h.vertex === v ? h : h.twin!);
    const face = mesh.loftBetweenEdges(ending(ra, a1), paired ? ending(rb, b1).twin! : ending(rb, b1));
    expect(face).toBeTruthy();
    return face!;
}

function area(mesh: HalfEdgeMesh, faces: Iterable<Face>): number {
    let sum = 0;
    for (const face of faces) {
        const t = faceFillTriangles(mesh, face) ?? [];
        for (let i = 0; i + 8 < t.length; i += 9) {
            const a = new Vector3(t[i], t[i + 1], t[i + 2]);
            const b = new Vector3(t[i + 3], t[i + 4], t[i + 5]).sub(a);
            const c = new Vector3(t[i + 6], t[i + 7], t[i + 8]).sub(a);
            sum += b.cross(c).length() / 2;
        }
    }
    return sum;
}

describe.each(FRAMES)('an open skin whose rulings cross — $name', (f: Frame) => {
    it('two sheets crossing along a curve: cut along a ruling and where its pieces cross, crossing nothing after', () => {
        const mesh = new HalfEdgeMesh();
        const face = loopSkin(mesh, f, true);
        expect(validateMesh(mesh)).toEqual([]);
        const before = area(mesh, [face]);
        const found = findSelfCrossings(mesh, [face]);
        expect(found.map((c) => c.kind)).toEqual(['rulings']);

        const r = resolveSelfCrossings(mesh, [face]);
        expect(r.found.map((c) => c.kind)).toContain('rulings');
        expect(r.reported).toEqual([]);
        expect(r.cutFaces).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(4);
        expect(findSelfCrossings(mesh, [...mesh.faces.values()])).toEqual([]);
        // The same surface, in pieces.
        expect(Math.abs(area(mesh, mesh.faces.values()) - before)).toBeLessThan(1e-3 * before);
    }, 300_000);

    it('a crossing that ends at a pinch point inside the face: the surface is singular there, reported as before and untouched', () => {
        const mesh = new HalfEdgeMesh();
        const face = loopSkin(mesh, f, false);
        const json = JSON.stringify(mesh.toJSON());
        const r = resolveSelfCrossings(mesh, [face]);
        expect(r.reported.map((c) => c.kind)).toEqual(['rulings']);
        expect(JSON.stringify(mesh.toJSON())).toBe(json);
    }, 300_000);
});
