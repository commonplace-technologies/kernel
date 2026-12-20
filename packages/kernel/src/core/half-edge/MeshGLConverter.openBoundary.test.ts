/**
 * `meshGLToHalfEdge` with `openBoundary`: an open soup is built with the
 * outside half of each boundary edge on no face, threaded round each
 * opening, which is how the kernel holds the edge of a sheet. Used by the
 * polygon imports (`.3dm` meshes, glTF), where geometry may be open.
 */
import { describe, it, expect } from 'vitest';
import { meshGLToHalfEdge, OpenBoundaryRejection } from './MeshGLConverter';
import { validateMesh } from './MeshValidator';

function soup(pos: number[], tris: number[]) {
    return { numProp: 3, vertProperties: new Float64Array(pos), triVerts: new Uint32Array(tris) };
}
const build = (pos: number[], tris: number[]) => meshGLToHalfEdge(soup(pos, tris), { mergeCoplanar: true, openBoundary: true });

describe('meshGLToHalfEdge — openBoundary', () => {
    it('builds a box with no lid as five faces round one opening', () => {
        const P = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];
        const T = [0, 2, 1, 0, 3, 2, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
        const m = build(P, T);
        expect(m.faces.size).toBe(5);
        expect(validateMesh(m, '+1')).toEqual([]);
        const outside = [...m.halfEdges.values()].filter((h) => h.face === null);
        expect(outside.length).toBe(4);
    });

    it('builds a quad sheet as one face', () => {
        const m = build([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], [0, 1, 2, 0, 2, 3]);
        expect(m.faces.size).toBe(1);
        expect(validateMesh(m, '+1')).toEqual([]);
    });

    it('builds a sheet with a hole as one face with an inner loop', () => {
        const P = [0, 0, 0, 3, 0, 0, 3, 3, 0, 0, 3, 0, 1, 1, 0, 2, 1, 0, 2, 2, 0, 1, 2, 0];
        const T = [0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
        const faces = [...build(P, T).faces.values()];
        expect(faces.length).toBe(1);
        expect(faces[0].innerLoops.length).toBe(1);
        expect(validateMesh(build(P, T), '+1')).toEqual([]);
    });

    it('refuses two sheets that touch at a corner, rather than thread the opening wrongly', () => {
        // Two triangles sharing only vertex 0.
        expect(() => build([0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0], [0, 1, 2, 0, 3, 4])).toThrow(OpenBoundaryRejection);
    });

    it('leaves a closed soup as it was', () => {
        const P = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
        const T = [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2];
        const m = build(P, T);
        expect([...m.halfEdges.values()].every((h) => h.face !== null)).toBe(true);
        expect(validateMesh(m, '+1', { expectClosed: true })).toEqual([]);
    });
});
