/**
 * `maxInwardOffset` casts from just inside a face's outline, not from
 * the outline itself.
 *
 * A ray cast from a corner runs along the planes of the faces beside the
 * corner, so it meets a wall flush with one of them exactly on that
 * wall's edge, and hit or miss came down to the last bit of the
 * coordinates. The model is a DeepCAD part's section (0006-00069038 at
 * its native size, in meters): a trapezoid prism with two tabs under its
 * base. Its slanted end, pushed in, sweeps into the nearer tab's side
 * wall, which is flush with the prism's front and back faces. With the
 * coordinates the replay builds (a few ulps apart), the corner rays
 * missed that wall at this size and hit it a thousand times larger, so
 * the push was a through-cut at one size and refused at the other.
 * The reverse graze: the rays from a tab's underside corners met the
 * base between the tabs on its edge and read the tab's own height as
 * the wall depth.
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { maxInwardOffset, planOffset } from './OffsetPlan';

/** The section in the XZ plane (drawn reversed, so it extrudes toward −Y). */
const PROFILE: [number, number][] = [
    [0.04, 0], [0.03365, 0], [0.03365, -0.00635], [0.02095, -0.00635], [0.02095, 0],
    [-0.02095, 0], [-0.02095, -0.00635], [-0.03365, -0.00635], [-0.03365, 0], [-0.04, 0],
    [-0.02, 0.04], [0.02, 0.04],
];
const THICK = 0.00635;

/** The positions the replay built, verbatim (the noise is the point). */
const AS_BUILT: [number, number, number][] = [
    [-0.04, -0.006350000000000001, 0], [-0.04, 0, 0],
    [-0.03365, -0.00635, -0.006350000000000001], [-0.03365, 0, -0.006350000000000001],
    [-0.03364999999999999, -0.006350000000000001, 0], [-0.03364999999999999, 0, 0],
    [-0.02095000000000001, -0.006350000000000001, 0], [-0.02095, -0.00635, -0.006350000000000001],
    [-0.02095, 0, -0.006350000000000001], [-0.02095, 0, 0],
    [-0.02, -0.006350000000000001, 0.04], [-0.02, 0, 0.04],
    [0.02, -0.006350000000000001, 0.04], [0.02, 0, 0.04],
    [0.020949999999999993, 0, 0], [0.020949999999999996, -0.006350000000000001, 0],
    [0.020949999999999996, -0.00635, -0.00635], [0.020949999999999996, 0, -0.00635],
    [0.03365, -0.006350000000000001, 0], [0.03365, -0.00635, -0.00635],
    [0.03365, 0, -0.00635], [0.03365, 0, 0],
    [0.04, -0.006350000000000001, 0], [0.04, 0, 0],
];

function build(scale: number, asBuilt: boolean): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const pts = PROFILE.map(([x, z]) => new Vector3(x * scale, 0, z * scale)).reverse();
    const v0 = mesh.addVertex(pts[0]);
    let v = v0;
    for (let i = 1; i < pts.length; i++) v = mesh.makeEdgeVertex(v, pts[i]).vertex;
    mesh.makeFaceEdge(v, v0);
    mesh.extrudeFace([...mesh.faces.values()][0], THICK * scale);
    if (asBuilt) {
        for (const vert of mesh.vertices.values()) {
            const p = vert.position;
            const match = AS_BUILT.find((q) => Math.abs(q[0] - p.x) + Math.abs(q[1] - p.y) + Math.abs(q[2] - p.z) < 1e-12);
            if (!match) throw new Error(`no as-built position for ${p.toArray()}`);
            p.set(...match);
        }
    }
    return mesh;
}

function faceFacing(mesh: HalfEdgeMesh, normal: Vector3, below?: number): Face {
    for (const f of mesh.faces.values()) {
        const verts = mesh.getFaceVertices(f, 'outer');
        if (mesh.computePathNormal(verts).distanceTo(normal) > 1e-9) continue;
        if (below !== undefined && !verts.every((v) => v.position.z < below && v.position.x < 0)) continue;
        return f;
    }
    throw new Error('no such face');
}

/** Within the samples' inset (a millionth of the face's size) of `expected`. */
function expectDepth(actual: number, expected: number): void {
    expect(Math.abs(actual - expected)).toBeLessThan(1e-5 * expected);
}

const SLANT = new Vector3(-2, 0, 1).normalize();
const DOWN = new Vector3(0, 0, -1);
/** The slanted end to the nearer tab's side wall, along the end's normal. */
const SLANT_DEPTH = (THICK * Math.sqrt(5)) / 2;
/** The left tab's underside up through the tab and the body to the slanted end. */
const TAB_DEPTH = THICK + 2 * (0.04 - 0.03365);

describe('maxInwardOffset: rays cast from inside the outline', () => {
    it('the as-built part: the slanted end finds the tab wall, the tab finds the far end', () => {
        const mesh = build(1, true);
        const slant = faceFacing(mesh, SLANT);
        const tab = faceFacing(mesh, DOWN, -0.001);
        expectDepth(maxInwardOffset(mesh, slant, SLANT), SLANT_DEPTH);
        expectDepth(maxInwardOffset(mesh, tab, DOWN), TAB_DEPTH);
        // Pushed 0.00837 in: past the tab wall, a through-cut.
        expect(planOffset(mesh, slant, -0.00837).kind).toBe('through-cut');
    });

    for (const scale of [0.001, 0.0254, 1, 7, 525.1470381727432, 984.2519685039371]) {
        it(`the same answers at ${scale}×`, () => {
            const mesh = build(scale, false);
            const slant = faceFacing(mesh, SLANT);
            const tab = faceFacing(mesh, DOWN, -0.001 * scale);
            expectDepth(maxInwardOffset(mesh, slant, SLANT) / scale, SLANT_DEPTH);
            expectDepth(maxInwardOffset(mesh, tab, DOWN) / scale, TAB_DEPTH);
        });
    }
});
