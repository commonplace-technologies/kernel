/**
 * A triangle mesh closed over the triangles left out of it
 * (`leftOutTriangles.ts`): a closed source mesh comes in closed.
 */
import { describe, expect, it } from 'vitest';

import { buildDefinitions } from '@commonplace-technologies/kernel/step-support';
import type { ImportIR, Vec3 } from '@commonplace-technologies/kernel/step-support';
import { capCorner, closeOverLeftOutTriangles } from './leftOutTriangles';
import { triangleSoupDefinition } from './triangleSoup';

const O: Vec3 = [0, 0, 0], X: Vec3 = [1, 0, 0], Y: Vec3 = [0, 1, 0], Z: Vec3 = [0, 0, 1];

function irOf(faces: Vec3[][]): ImportIR {
    return {
        irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test',
        definitions: [{ id: 'd', faces: faces.map((outer) => ({ outer })) }],
        instances: [{ definition: 'd', transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }],
        notLoaded: [],
    };
}

function build(faces: Vec3[][]) {
    const [b] = buildDefinitions(irOf(faces), { allowOpen: true });
    expect(b.status).toBe('built');
    return b;
}

describe('closeOverLeftOutTriangles', () => {
    it('reads a cap by the corner between the other two', () => {
        expect(capCorner([O, [0.5, 0, 0], X], 0)).toBe(1);
        expect(capCorner([O, [0.5, 1e-15, 0], X], 0)).toBe(1);
        expect(capCorner([O, [0.5, 1e-3, 0], X], 0)).toBe(-1);
        expect(capCorner([O, [0.5, 1e-3, 0], X], 1e-2)).toBe(1);
        expect(capCorner([O, X, Y], 1e-2)).toBe(-1);
    });

    it('puts a cap\'s middle corner on the side it lies along', () => {
        // A tetrahedron whose side O–X is whole in one face and halved in the other, a cap between them.
        const M: Vec3 = [0.5, 0, 0];
        const faces: Vec3[][] = [[O, Y, M], [M, Y, X], [O, X, Z], [O, Z, Y], [X, Y, Z], [O, M, X]];
        const closed = closeOverLeftOutTriangles({ id: 'd', faces: faces.map((outer) => ({ outer })) }, new Set([5]), 0);
        expect(closed.split).toBe(1);
        expect(closed.faces).toHaveLength(5);
        expect(closed.faces[2].outer).toEqual([O, M, X, Z]);
        // Without the pass the build closes the seam O–X itself (a corner on a side, within the
        // linear tolerance: `closedSeams`); with it, the mesh comes in closed.
        expect(build(faces.slice(0, 5))).toMatchObject({ open: false, closedSeams: 1 });
        expect(build(closed.faces.map((f) => f.outer)).open).toBe(false);
    });

    it('closes a run of caps along one line', () => {
        // O–X whole on one side, in three parts on the other, two caps between.
        const A: Vec3 = [0.25, 0, 0], B: Vec3 = [0.75, 0, 0];
        const faces: Vec3[][] = [[O, Y, A], [A, Y, B], [B, Y, X], [O, X, Z], [O, Z, Y], [X, Y, Z], [O, A, B], [O, B, X]];
        const closed = closeOverLeftOutTriangles({ id: 'd', faces: faces.map((outer) => ({ outer })) }, new Set([6, 7]), 0);
        expect(closed.faces[3].outer).toEqual([O, A, B, X, Z]);
        expect(build(closed.faces.map((f) => f.outer)).open).toBe(false);
    });

    it('joins a needle\'s near corners in every face', () => {
        // The corner X stands twice, a hair apart, with two needles between the copies.
        const tol = 1e-6;
        const X2: Vec3 = [1, 0, 1e-7];
        const faces: Vec3[][] = [[O, Y, X2], [O, X2, Z], [O, Z, Y], [X, Y, Z], [X2, Y, X], [X, Z, X2]];
        const closed = closeOverLeftOutTriangles({ id: 'd', faces: faces.map((outer) => ({ outer })) }, new Set([4, 5]), tol);
        expect(closed.joined).toBe(2);
        expect(closed.faces).toHaveLength(4);
        // Without the pass the build joins the copies itself (within the linear tolerance: `closedSeams`).
        expect(build(faces.slice(0, 4))).toMatchObject({ open: false, closedSeams: 1 });
        const b = build(closed.faces.map((f) => f.outer));
        expect(b.open).toBe(false);
        expect(b.mesh!.faces.size).toBe(4);
    });

    it('keeps a left-out face its joins leave with an area', () => {
        // A four-point face flagged for two corners a hair apart is a triangle once they are one.
        const tol = 1e-6;
        const X2: Vec3 = [1, 0, 1e-7];
        const faces: Vec3[][] = [[O, Y, X], [O, X, X2, Z], [O, Z, Y], [X2, Y, Z], [X2, X, Y]];
        const closed = closeOverLeftOutTriangles({ id: 'd', faces: faces.map((outer) => ({ outer })) }, new Set([1, 4]), tol);
        expect(closed.restored).toEqual([1]);
        expect(closed.faces).toHaveLength(4);
        expect(build(closed.faces.map((f) => f.outer)).open).toBe(false);
    });

    it('leaves a mesh with nothing left out as it is', () => {
        const def = { id: 'd', faces: [[O, Y, X], [O, X, Z], [O, Z, Y], [X, Y, Z]].map((outer) => ({ outer: outer as Vec3[] })) };
        const closed = closeOverLeftOutTriangles(def, new Set(), 1e-6);
        expect(closed.faces).toEqual(def.faces);
        expect(closed.faces[0]).toBe(def.faces[0]);
    });
});

describe('triangleSoupDefinition', () => {
    it('closes the soup over a triangle with three corners in a line', () => {
        const M: Vec3 = [0.5, 0, 0];
        const pts = [O, X, Y, Z, M];
        // O–X halved on the Y side, whole on the Z side, the cap O, M, X between.
        const tris = [0, 2, 4, 4, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3, 0, 4, 1];
        const def = triangleSoupDefinition('mesh', undefined, tris, (i) => pts[i])!;
        expect(def.faces).toHaveLength(5);
        const [b] = buildDefinitions({ ...irOf([]), definitions: [def], instances: [{ definition: 'mesh', transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }] }, { allowOpen: true });
        expect(b.status).toBe('built');
        expect(b.open).toBe(false);
        expect(b.mesh!.faces.size).toBe(4);
    });
});
