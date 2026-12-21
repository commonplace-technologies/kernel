import { type Developable } from './paperSurface';
import { type MeshTopology } from './paperMesh';
/** @internal */
export interface BorderOptions {
    /** Largest distance from a triangle's corners to its chart's surface, model units. */
    gap: number;
    /** Each chart's sharp region; a triangle `t` may only take a chart of region `region[t]`. */
    chartRegion: Int32Array;
    triRegion: Int32Array;
    /** Passes over every chart. Default 2. */
    passes?: number;
    /**
     * Weight of closeness against seam length. A triangle costs `fit × area × d / gap²` on a chart whose surface
     * lies `d` from it on average, so a border settles where the two surfaces cross, where their flat images agree.
     */
    fit?: number;
    /** Per half-edge factor on a seam's cost there (1 by default): below 1 along feature curves, so borders follow them. */
    seamCost?: Float64Array;
}
/**
 * New chart labels for `of`, borders shortened; `of` is left as it was.
 * @internal
 */
export declare function fitBorders(top: MeshTopology, of: Int32Array, count: number, surface: (c: number) => Developable, opts: BorderOptions): Int32Array;
