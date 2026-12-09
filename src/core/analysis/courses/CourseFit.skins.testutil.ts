/**
 * Skins for the course-fitting tests (plan 113): imported
 * freeform faces as bicubic rational Bézier patches.
 */
import { Vector3 } from '../../math/linear';
import type { Face, HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { makeRationalBezierBicubicPatchFace } from '../../half-edge/CurvedSurfaceBuilders';

const ONES = Array.from({ length: 16 }, () => 1);

function patch(mesh: HalfEdgeMesh, at: (i: number, j: number) => Vector3, weights: readonly number[] = ONES): Face {
    const controls: Vector3[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(at(i, j));
    const face = makeRationalBezierBicubicPatchFace(mesh, controls, weights);
    if (!face) throw new Error('courseSkins: patch refused');
    return face;
}

/**
 * The cubic Bézier controls of a circular arc of radius `r` from `a0` to `a1` (radians), in the xy plane.
 * @internal
 */
export function arcControls(r: number, a0: number, a1: number): Vector3[] {
    const k = (4 / 3) * Math.tan((a1 - a0) / 4);
    const p = (a: number) => new Vector3(r * Math.cos(a), r * Math.sin(a), 0);
    const t = (a: number) => new Vector3(-Math.sin(a), Math.cos(a), 0).multiplyScalar(r * k);
    return [p(a0), p(a0).add(t(a0)), p(a1).sub(t(a1)), p(a1)];
}

/**
 * A curved wall: a 60° stretch (the `index`-th) of a circle of radius
 * `r`, from `z = 0` to `z = h`, leaning in by `lean` at the top so it is
 * a cone-like wall, not a cylinder. Neighboring indices share an edge.
 * @internal
 */
export function curvedWallSkin(mesh: HalfEdgeMesh, index = 0, r = 10, h = 10, lean = 1): Face {
    const a0 = (index * Math.PI) / 3, a1 = ((index + 1) * Math.PI) / 3;
    return patch(mesh, (i, j) => {
        const f = j / 3;
        const ring = arcControls(r - lean * f, a0, a1);
        return ring[i].setZ(h * f);
    });
}

/**
 * A doubly curved wall: `w` long in x, `h` tall in z, its middle bulging
 * out by `bulge` in y. Synclastic: curved along and across the courses.
 * @internal
 */
export function bulgeSkin(mesh: HalfEdgeMesh, w = 10, h = 8, bulge = 2): Face {
    return patch(mesh, (i, j) => {
        const inner = (i === 1 || i === 2) && (j === 1 || j === 2);
        const edge = (i === 1 || i === 2) !== (j === 1 || j === 2);
        const y = inner ? bulge : edge ? bulge / 2 : 0;
        return new Vector3((w * i) / 3, y, (h * j) / 3);
    });
}

/**
 * A saddle wall: `w` long in x, `h` tall in z; curved outward along the
 * courses and inward across them (anticlastic, as much of a Bilbao bay is).
 * @internal
 */
export function saddleSkin(mesh: HalfEdgeMesh, w = 10, h = 8, depth = 1.5): Face {
    return patch(mesh, (i, j) => {
        const along = i === 1 || i === 2 ? depth : 0;
        const across = j === 1 || j === 2 ? -depth : 0;
        return new Vector3((w * i) / 3, along + across, (h * j) / 3);
    });
}

/**
 * A pillowed wall: `w` long in x, `h` tall in z, bulging out by `bulge`
 * as the product of its two directions (not a translation surface, so
 * the rulings conjugate to its sections turn along them).
 * @internal
 */
export function pillowSkin(mesh: HalfEdgeMesh, w = 10, h = 8, bulge = 3): Face {
    const c = [0, 1, 1, 0];
    return patch(mesh, (i, j) => new Vector3((w * i) / 3 + (j - 1.5) * 0.8 * c[i], bulge * c[i] * c[j], (h * j) / 3));
}

/**
 * The bay skin: 20 m along
 * x, 12 m tall from z = 4, bulging 3 m out of its plane and sheared.
 * @internal
 */
export function baySkin(mesh: HalfEdgeMesh): Face {
    return patch(mesh, (i, j) => {
        const bulge = (i === 1 || i === 2) && (j === 1 || j === 2) ? 3 : 0;
        return new Vector3((20 * i) / 3, bulge + 0.6 * j * (i - 1.5), 4 + (12 * j) / 3);
    });
}
