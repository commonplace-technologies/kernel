import { type Developable, type Fit } from './paperSurface';
import { type MeshTopology } from './paperMesh';
import type { Regions } from './paperMesh';
/** @internal */
export interface Charts extends Regions {
    /** Each chart's developable and its gap. */
    fits: Fit[];
}
/** @internal */
export interface ChartOptions {
    /** Largest distance from a chart's vertices to its developable, model units. */
    gap: number;
    /** Triangles per seed cluster. Default: enough for about 3000 seeds, at least 8. */
    seedSize?: number;
    /** Most vertices a fit reads; larger clusters are sampled evenly. Default 1500. */
    maxSample?: number;
    /** Largest share of a chart's area that may face away from its surface's normal. Default 1 (off): `liesFlat` catches charts that fold. */
    misfacing?: number;
    /** Passes of the border smoothing. Default 6; 0 skips it. */
    smoothPasses?: number;
    /** Passes of the dissolve step. Default 4; 0 skips it. */
    dissolvePasses?: number;
    /**
     * Per half-edge, 0 to 1: how much a seam is wanted there (a crease the caller marks). Seeds do not
     * cross such edges, and two clusters whose shared border follows them merge after every other pair.
     */
    crease?: Float64Array;
    /** The kinds of surface a chart may be. Default all three. */
    kinds?: readonly Developable['kind'][];
}
/** @internal */
export declare function developableCharts(top: MeshTopology, sharp: Regions, opts: ChartOptions): Charts;
