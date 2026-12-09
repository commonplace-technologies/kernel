/**
 * Concave prism fixtures shared by the concave-soup and concave-shell
 * regressions: a footprint, three frames (axis-aligned; rotated, tilted
 * and off-origin; building scale in that same tilted frame), and the
 * closed forms the tests compare against.
 */
import { Euler, Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addPolygonPrismShell } from './CuboidBuilder';

/** @internal */
export type Footprint = readonly (readonly [number, number])[];

/**
 * Six corners, one reflex. Only (0,0) sees every other corner.
 * @internal
 */
export const L_FOOTPRINT: Footprint = [[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]];
/**
 * Eight corners, two reflex. No corner sees every other corner.
 * @internal
 */
export const U_FOOTPRINT: Footprint = [
    [0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3],
];

/** @internal */
export interface Frame {
    name: string;
    /** Uniform scale applied to the footprint and the height. */
    scale: number;
    matrix: Matrix4;
}

const TILT = new Matrix4().makeRotationFromEuler(new Euler(0.61, -0.37, 1.13));

/** @internal */
export const FRAMES: readonly Frame[] = [
    { name: 'axis-aligned', scale: 1, matrix: new Matrix4() },
    {
        name: 'rotated, tilted, off-origin',
        scale: 1,
        matrix: new Matrix4().makeTranslation(12.5, -7.25, 4).multiply(TILT),
    },
    {
        name: 'building scale, tilted, off-origin',
        scale: 12,
        matrix: new Matrix4().makeTranslation(240, -130, 35).multiply(TILT),
    },
];

/**
 * A prism over `footprint`, of height `scale`, placed in `frame`.
 * @internal
 */
export function buildPrism(footprint: Footprint, frame: Frame): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const corners = footprint.map(([x, y]) =>
        new Vector3(x * frame.scale, y * frame.scale, 0).applyMatrix4(frame.matrix));
    addPolygonPrismShell(mesh, corners, frame.scale);
    return mesh;
}

/**
 * Shoelace area of the footprint (unit scale).
 * @internal
 */
export function footprintArea(footprint: Footprint): number {
    let twice = 0;
    for (let i = 0; i < footprint.length; i++) {
        const [ax, ay] = footprint[i];
        const [bx, by] = footprint[(i + 1) % footprint.length];
        twice += ax * by - bx * ay;
    }
    return Math.abs(twice) / 2;
}

/**
 * Perimeter of the footprint (unit scale).
 * @internal
 */
export function footprintPerimeter(footprint: Footprint): number {
    let p = 0;
    for (let i = 0; i < footprint.length; i++) {
        const [ax, ay] = footprint[i];
        const [bx, by] = footprint[(i + 1) % footprint.length];
        p += Math.hypot(bx - ax, by - ay);
    }
    return p;
}
