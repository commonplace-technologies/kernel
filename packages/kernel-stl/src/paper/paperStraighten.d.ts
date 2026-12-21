import type { Developable } from './paperSurface';
import { type MeshTopology } from './paperMesh';
/** @internal */
export interface Straightened {
    top: MeshTopology;
    of: Int32Array;
    runs: number;
    cut: number; /** Each triangle's triangle in the input `top`. */
    parent: Int32Array;
}
/**
 * `of`: the chart of each triangle; `surface(c)`, `gap(c)`: chart c's developable and gap.
 * `keep(a, b)`: false where charts a and b meet along an edge that must stay (a sharp edge).
 * @internal
 */
export declare function straightenSeams(top: MeshTopology, of: Int32Array, surface: (c: number) => Developable, gap: number, keep: (a: number, b: number) => boolean, onCurve?: (a: number, b: number) => boolean): Straightened;
