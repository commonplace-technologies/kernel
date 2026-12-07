/**
 * The model corpus's records, and the comparison of a result's measures
 * with OpenCASCADE's of the same model (scripts/corpus/run.mjs).
 */

/** OpenCASCADE's measures of a model, or of its own result of the same Boolean. */
export interface Reference {
    area: number;
    /** Absent where the model bounds no volume. */
    volume?: number;
    centroid?: [number, number, number];
    bbox?: [[number, number, number], [number, number, number]];
    /** Closed shells bounding the result. */
    shells?: number;
    /** Each measure must agree within `rel` of its own size; 1e-6 when unset. */
    rel?: number;
}

/** A step a suite runs on each model. */
export type Step =
    | { op: 'import' }
    | { op: 'subtract-box'; size?: number }
    | { op: 'push-faces'; faces?: number; distance?: number }
    | { op: 'boolean'; kind: 'fuse' | 'cut' | 'tuc' | 'common'; reference?: Reference; expectEmpty?: boolean };

/** A suite's manifest: where its models come from and the steps every case runs. */
export interface Suite {
    suite: string;
    steps: Step[];
}

/** One case: its model's file in the cache, and the steps when they are its own. */
export interface Entry {
    id: string;
    file: string;
    sha256: string;
    kind?: 'step' | 'deepcad';
    /** A DeepCAD sequence's scale. */
    scale?: number;
    /** OpenCASCADE's measures of the model as read or built. */
    reference?: Reference;
    steps?: Step[];
}

export interface Manifest extends Suite {
    entries: Entry[];
}

/**
 * How one step came out: `ok`; `wrong` (a result that misses the
 * reference, fails the validator, or moved the volume the wrong way);
 * `refused` (the edit refused, with its code); `read-failed`, `threw`, or
 * `timeout`.
 */
export interface StepOutcome {
    status: 'ok' | 'wrong' | 'refused' | 'read-failed' | 'threw' | 'timeout';
    detail?: string;
    /** The engine that made a Boolean's result. */
    engine?: 'exact' | 'bsp';
    /** Curved faces a Boolean left as flat facets. */
    faceted?: number;
    /** Faces the reader left out. */
    lost?: number;
}

/** A case's steps, by key (`import`, `subtract-box#0`, `push#0.1+`, `boolean`, …). */
export interface CaseOutcome {
    id: string;
    steps: Record<string, StepOutcome>;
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
    if (ref.volume !== undefined && !near(volume, ref.volume)) misses.push(`volume ${volume.toPrecision(8)} for ${ref.volume.toPrecision(8)}`);
    if (ref.centroid && volume !== 0) {
        const diag = ref.bbox ? Math.hypot(...ref.bbox[1].map((v, i) => v - ref.bbox![0][i])) : 1;
        const off = Math.hypot(...c.map((v, i) => v / volume - ref.centroid![i]));
        if (off > rel * diag) misses.push(`centroid off by ${off.toPrecision(3)}`);
    }
    if (ref.shells !== undefined && shells !== ref.shells) misses.push(`${shells} shells for ${ref.shells}`);
    return misses;
}
