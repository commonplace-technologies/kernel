/**
 * The OpenCASCADE Boolean check's records and its comparison of a result
 * with OpenCASCADE's (scripts/occt/run.mjs).
 */

/** OpenCASCADE's measures of its own result of the same Boolean. */
export interface Reference {
    area: number;
    volume: number;
    centroid?: [number, number, number];
    bbox?: [[number, number, number], [number, number, number]];
    /** Closed shells bounding the result. */
    shells?: number;
    /** Each measure must agree within `rel` of its own size; 1e-6 when unset. */
    rel?: number;
}

/** One case of the manifest: a STEP file holding the two operands, and the Boolean. */
export interface Entry {
    id: string;
    file: string;
    sha256: string;
    steps: [{ op: 'boolean'; kind: 'fuse' | 'cut' | 'tuc' | 'common'; reference?: Reference; expectEmpty?: boolean }];
}

/**
 * How a case came out: `ok` (OpenCASCADE's result to `rel`, or no result
 * where it has none), `wrong` (a result that misses it), `refused` (the
 * edit refused, with its code), `read-failed`, `threw`, or `timeout`.
 */
export interface Outcome {
    id: string;
    status: 'ok' | 'wrong' | 'refused' | 'read-failed' | 'threw' | 'timeout';
    detail?: string;
    /** The engine that made the result. */
    engine?: 'exact' | 'bsp';
    /** Curved faces left as flat facets. */
    faceted?: number;
    ms: number;
}

/** What `computeMassProperties` returns, as far as the comparison reads it. */
interface Measured {
    shells: { closed: boolean; area: number; volume: number | null; centroid: readonly [number, number, number] | null }[];
}

/** The measures `measured` misses, by name: `area`, `volume`, `centroid`, `shells`. */
export function compareReference(measured: Measured, ref: Reference): string[] {
    const rel = ref.rel ?? 1e-6;
    let area = 0, volume = 0, shells = 0;
    const c = [0, 0, 0];
    for (const sh of measured.shells) {
        area += sh.area;
        if (!sh.closed || sh.volume === null) continue;
        shells++;
        volume += sh.volume;
        if (sh.centroid) for (let i = 0; i < 3; i++) c[i] += sh.centroid[i] * sh.volume;
    }
    const near = (got: number, want: number) => Math.abs(got - want) <= rel * Math.max(Math.abs(want), Number.MIN_VALUE);
    const misses: string[] = [];
    if (!near(area, ref.area)) misses.push(`area ${area.toPrecision(8)} for ${ref.area.toPrecision(8)}`);
    if (!near(volume, ref.volume)) misses.push(`volume ${volume.toPrecision(8)} for ${ref.volume.toPrecision(8)}`);
    if (ref.centroid && volume !== 0) {
        const diag = ref.bbox ? Math.hypot(...ref.bbox[1].map((v, i) => v - ref.bbox![0][i])) : 1;
        const off = Math.hypot(...c.map((v, i) => v / volume - ref.centroid![i]));
        if (off > rel * diag) misses.push(`centroid off by ${off.toPrecision(3)}`);
    }
    if (ref.shells !== undefined && shells !== ref.shells) misses.push(`${shells} shells for ${ref.shells}`);
    return misses;
}
