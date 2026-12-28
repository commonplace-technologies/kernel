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
    | { op: 'reference' }
    | { op: 'quantities' }
    | { op: 'placement' }
    | { op: 'document' }
    | { op: 'attributes' }
    | { op: 'fold-states' }
    | { op: 'write' }
    | { op: 'stl-fit' }
    | { op: 'stl-roundtrip' }
    | { op: 'sheet' }
    | { op: 'dxf-draw' }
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
    kind?: 'step' | 'deepcad' | 'ifc' | 'fold' | 'stl' | 'dxf';
    /** A DeepCAD sequence's scale. */
    scale?: number;
    /** OpenCASCADE's measures of the model as read or built. */
    reference?: Reference;
    steps?: Step[];
    /** Runs alone, after the rest, with a larger heap: the case needs more memory than a shared runner leaves it. */
    solo?: boolean;
}

export interface Manifest extends Suite {
    entries: Entry[];
}

/**
 * How one step came out: `ok`; `near` (the result's measures miss
 * OpenCASCADE's by more than the step allows but by no more than
 * {@link NEAR} of each measure, with the same closed shells and a clean
 * validator); `wrong` (a result that misses the reference by more, misses
 * its shell count, fails the validator, or moved the volume the wrong
 * way); `unchecked` (OpenCASCADE's own measures of the model are not
 * usable, so only the validator held the step); `refused` (the edit
 * refused, with its code); `read-failed`, `threw`, or `timeout`.
 */
export interface StepOutcome {
    status: 'ok' | 'near' | 'wrong' | 'unchecked' | 'refused' | 'read-failed' | 'threw' | 'timeout';
    detail?: string;
    /** The engine that made a Boolean's result. */
    engine?: 'exact' | 'bsp';
    /** Curved faces a Boolean left as flat facets. */
    faceted?: number;
    /** Faces the reader left out (for an IFC model, body items it does not read). */
    lost?: number;
    /** IFC elements whose volume agrees with the reference: fewer than recorded is a regression. */
    agree?: number;
}

/** A case's steps, by key (`import`, `subtract-box#0`, `push#0.1+`, `boolean`, …). */
export interface CaseOutcome {
    id: string;
    steps: Record<string, StepOutcome>;
    ms: number;
    /** Milliseconds by operation (`read`, then each manifest step's `op`); read by scripts/quality/measure.mjs, never recorded. */
    times?: Record<string, number>;
    /** The worker process's peak resident memory so far, in bytes (`process.resourceUsage().maxRSS`). */
    peakRss?: number;
    /** The heap in use when the case ended, in bytes: the runner starts a new process once it is large. */
    heap?: number;
    /**
     * The case's calls that reached the BSP engine, every step's, an
     * Offset's own Booleans included: on their own, and by the exact
     * engine's refusal after it refused. Absent when none did. Read for
     * the run's report only: the record holds the steps.
     */
    bsp?: { alone: number; fallback: Record<string, number> };
}

/** What `computeMassProperties` returns, as far as the comparison reads it. */
interface Measured {
    shells: { closed: boolean; area: number; volume: number | null; centroid: readonly [number, number, number] | null }[];
}

/**
 * The largest miss, as a share of the measure's own size, that still
 * counts as `near` rather than `wrong`: 0.1%. Below it, the kernel and
 * OpenCASCADE can disagree because each measures curved, trimmed faces to
 * a tolerance of its own, so the miss is listed apart from the results
 * that are plainly wrong; it does not pass.
 */
export const NEAR = 1e-3;

/** A reference no comparison can use: OpenCASCADE read the model as unbounded. */
export function unusableReference(ref: Reference): string | null {
    const big = (v: number) => !Number.isFinite(v) || Math.abs(v) > 1e30;
    if (big(ref.area) || (ref.volume !== undefined && big(ref.volume)) || ref.bbox?.flat().some(big)) {
        return `OpenCASCADE's own reading of the model is unbounded (area ${ref.area.toPrecision(3)}), so there is nothing to compare`;
    }
    return null;
}

/** A share of a measure as a percentage, to two significant figures. */
const percent = (share: number) => (share >= 1 ? `${Math.round(share * 100)}%` : `${Number((share * 100).toPrecision(2))}%`);

/** How far a measure is off, for a step's detail. */
const offBy = (share: number) => (Number.isFinite(share) ? `off by ${percent(share)}` : 'the reference has none');

/**
 * How `measured` compares with `ref`: the measures it misses (`area`,
 * `volume`, `centroid`, `shells`), each with its size as a share of the
 * measure, and the outcome they make: `ok`, `near` or `wrong`.
 */
export function compareReference(measured: Measured, ref: Reference): { status: 'ok' | 'near' | 'wrong'; misses: string[] } {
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
    const share = (got: number, want: number) => (want === 0 ? (got === 0 ? 0 : Infinity) : Math.abs(got - want) / Math.abs(want));
    const misses: string[] = [];
    let worst = 0;
    const miss = (text: string, s: number) => { misses.push(`${text} (${offBy(s)})`); worst = Math.max(worst, s); };
    const a = share(area, ref.area);
    if (a > rel) miss(`area ${area.toPrecision(8)} for ${ref.area.toPrecision(8)}`, a);
    if (ref.volume !== undefined) {
        const v = share(volume, ref.volume);
        if (v > rel) miss(`volume ${volume.toPrecision(8)} for ${ref.volume.toPrecision(8)}`, v);
    }
    if (ref.centroid && volume !== 0) {
        const diag = ref.bbox ? Math.hypot(...ref.bbox[1].map((v, i) => v - ref.bbox![0][i])) : 1;
        const off = Math.hypot(...c.map((v, i) => v / volume - ref.centroid![i]));
        if (off > rel * diag) {
            misses.push(`centroid off by ${off.toPrecision(3)} (${percent(off / diag)} of the box diagonal)`);
            worst = Math.max(worst, off / diag);
        }
    }
    let shellMiss = false;
    if (ref.shells !== undefined && shells !== ref.shells) { misses.push(`${shells} shells for ${ref.shells}`); shellMiss = true; }
    return { status: misses.length === 0 ? 'ok' : !shellMiss && worst <= NEAR ? 'near' : 'wrong', misses };
}
