/**
 * `meetsBothOnlyOnLoops`: a curve the face × face solve could not put in
 * exact form is no cut when, inside both faces, it runs only along
 * boundary both hold. The push's grow fallback fuses a prism whose wall
 * shares an edge with a fillet tangent to it (ABC 00064046); the solve
 * traces the tangency along that edge and past its ends, where the
 * surfaces go on beyond the faces.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { meetsBothOnlyOnLoops } from './ContactAlongLoops';

const TOL = 1e-9;

/** The face of `faces` whose loop lies in the plane z = `z`, facing `up` (or down). */
function flatAtZ(mesh: HalfEdgeMesh, faces: readonly Face[], z: number, up: boolean): Face {
    const f = faces.find((g) => {
        const vs = mesh.getFaceVertices(g, 'outer');
        if (!vs.every((v) => Math.abs(v.position.z - z) < 1e-12)) return false;
        const [a, b, c] = vs.map((v) => v.position);
        return (b.clone().sub(a).cross(c.clone().sub(a)).z > 0) === up;
    });
    if (!f) throw new Error(`no face at z = ${z}`);
    return f;
}

/**
 * A's bottom (z = 0, x and y in [0, 1]) and B's top (z = 0, x in
 * [0.5, 1.5], y in [0, 1]): two faces lying on each other over x in
 * [0.5, 1], facing each other, as a grown prism's wall lies on the wall
 * beside it.
 */
function facesOnEachOther(): [{ mesh: HalfEdgeMesh; face: Face }, { mesh: HalfEdgeMesh; face: Face }] {
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    const fa = addCuboidShell(a, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const fb = addCuboidShell(b, { min: new Vector3(0.5, 0, -1), max: new Vector3(1.5, 1, 0) });
    return [{ mesh: a, face: flatAtZ(a, fa, 0, false) }, { mesh: b, face: flatAtZ(b, fb, 0, true) }];
}

const segment = (p: Vector3, q: Vector3) => (t: number) => p.clone().lerp(q, t);

describe('meetsBothOnlyOnLoops', () => {
    it('takes a curve along an edge both faces hold, running past it off one face or the other', () => {
        const on = facesOnEachOther();
        // y = 0: A's edge for x in [0, 1], B's for x in [0.5, 1.5]; inside both only on [0.5, 1].
        expect(meetsBothOnlyOnLoops(segment(new Vector3(0.25, 0, 0), new Vector3(1.4, 0, 0)), on, TOL, 64)).toBe(true);
    });

    it('refuses a curve across the inside of both faces', () => {
        const on = facesOnEachOther();
        expect(meetsBothOnlyOnLoops(segment(new Vector3(0.6, 0.5, 0), new Vector3(0.9, 0.5, 0)), on, TOL, 64)).toBe(false);
    });

    it("refuses a curve along one face's edge across the inside of the other", () => {
        const on = facesOnEachOther();
        // x = 1: A's edge, but inside B's face.
        expect(meetsBothOnlyOnLoops(segment(new Vector3(1, 0.2, 0), new Vector3(1, 0.8, 0)), on, TOL, 64)).toBe(false);
        // x = 0.5: B's edge, but inside A's face.
        expect(meetsBothOnlyOnLoops(segment(new Vector3(0.5, 0.2, 0), new Vector3(0.5, 0.8, 0)), on, TOL, 64)).toBe(false);
    });

    it('takes a curve that stays outside one of the faces', () => {
        const on = facesOnEachOther();
        expect(meetsBothOnlyOnLoops(segment(new Vector3(0.1, 0.5, 0), new Vector3(0.4, 0.5, 0)), on, TOL, 64)).toBe(true);
    });
});
