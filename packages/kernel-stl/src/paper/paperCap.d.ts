import type { Developable } from './paperSurface';
import { type V3 } from '../stlMath';
import type { V2 } from './paperMesh';
/** @internal */
export interface RailFrame {
    a: V3;
    e1: V3;
    e2: V3;
    base: V3;
    cone: boolean;
    at: (t: number, g: number) => V3;
}
/**
 * A cylinder's or cone's frame: its axis, two directions across it, and the point at angle `t`, place `g` along the generator.
 * @internal
 */
export declare function railFrame(s: Developable & {
    kind: 'cylinder' | 'cone';
}): RailFrame;
/**
 * (angle about the axis, unwrapped along the loop; place along the generator)
 * per point; with `near`, the first angle is taken on the branch nearest it.
 * @internal
 */
export declare function unwrap(pts: V3[], f: RailFrame, near?: number): V2[];
/**
 * How far the loop turns about the axis on its way round (about 0 for a disc beside the axis).
 * @internal
 */
export declare function windingOf(tg: V2[], pts: V3[], f: RailFrame): number;
/**
 * A cone cap's face: a loop of rim corners that goes once round the apex,
 * as a `trimmed-rail` face from a rim arc (rail A, a whole turn) to the
 * apex (rail B, a point), slit along the ruling through its first corner
 * (`u` = 0 and 1 there). Each corner's (u, v), the face, and its surface
 * point `S(u, v)`, in the output's unit.
 * @internal
 */
export declare function capPlan(pts: V3[], s: Developable & {
    kind: 'cone';
}, k: number): {
    start: number;
    uv: V2[];
    surface: object;
    host: object;
    S: (uv: V2) => V3;
} | string;
/**
 * A cone cap whose outline already reaches toward the apex: at a corner
 * on the apex (a sector's tip), or along the piece's own slit (a run out
 * along one ruling and back through the same corners). The face is slit
 * there and no other way: its loop runs from the apex (that corner, or a
 * new one at the slit's tip) down the ruling it leaves along (`u` = 0 on
 * a slit), round the rim, and back up the ruling it arrives along (`u` = 1
 * on a slit). The loop's other corners at the apex (one beside it on the
 * slit) are left out: they are the apex. `null` when the loop neither
 * reaches the apex nor has a slit.
 * @internal
 */
export declare function apexCapPlan(loop: number[], pts: V3[], s: Developable & {
    kind: 'cone';
}, k: number): {
    /** The loop's corner at the apex, or -1 for a new corner there. */
    apex: number;
    loop: number[];
    uv: V2[];
    lastEnd: V2;
    surface: object;
    host: object;
    S: (uv: V2) => V3;
} | string | null;
/**
 * Pairs of sides `i < j` of a closed (u, v) polygon that cross, not counting neighbors.
 * @internal
 */
export declare function uvCrossings(uv: V2[]): [number, number][];
