/**
 * ADR-118 — the record a commit keeps of its exact-first Booleans while the
 * exact engine answers them off the main thread (decision 2026-10-24).
 *
 * Bake and Solidify, with the `exactBooleanFirst` gate on, plan through
 * {@link ExactRefineTrace.engine}. An exact-first call the record does not hold
 * runs nothing: it is recorded as a job for the worker (the operands as
 * `meshToJSON` snapshots) and answered with {@link PENDING_RESULT}. The
 * rest of that pass runs no Boolean of its own (a call without
 * `exactFirst`, or a refused call not yet run again, is answered pending
 * too), so a planner that reads a pending answer as a refusal pays for no
 * Boolean on this thread; but every other exact-first call it still meets is recorded
 * as well, so the worker gets all of a round's independent jobs at once
 * (Solidify goes on to its other groups when one waits). The caller
 * commits nothing while the record has jobs; when they are answered it
 * plans again through the same trace. A recorded call is then answered
 * from the record: the exact result when there is one; the refusal
 * itself when the engine's refusal is a verdict on the result
 * (`ExactBooleanPolicy.ts`: pinched, over the tolerance cap), which no
 * fallback may override; and otherwise (another refusal, a timeout) the
 * whole exact-first Boolean of the base engine, run then on this thread and
 * kept: its retries (the trims' weld, shell by shell, bent flat faces
 * split) may answer where the worker's bare exact engine refused, then the
 * BSP engine's answer where nothing is left faceted, else a refusal
 * (decided 2026-12-18: no faceted answer). A planner whose later
 * Booleans read an earlier one's result meets one new call per pass along
 * that chain, so it takes one round per step of it.
 * {@link ExactRefineTrace.settle} stops the waiting: from then on a call
 * the record does not hold runs the base engine's exact-first Boolean at once.
 *
 * Calls are matched by their operation and by a fingerprint of each
 * operand (see `fingerprint`: its faces, loops, curves and exact
 * positions, hashed), not by ids: the planner's operands are rebuilt on
 * each pass, and a copy of a shell already in the mesh is given fresh
 * ids.
 *
 * A call that does not ask for the exact engine first (no `exactFirst`:
 * Solidify's polyhedral groups and touch test) goes straight to the base
 * engine, unless the pass is already waiting. Bake asks for it on a
 * polyhedral pair too (decision 2026-11-14).
 * @see ADR-118
 * @internal
 */
import { say } from '../messages/say';
import { sentencesAtLoad } from '../messages/sayAtLoad';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { edgeCurveToJSON } from '../half-edge/EdgeCurve';
import { faceSurfaceToJSON } from '../half-edge/FaceSurface';
import { meshFromJSON, meshToJSON } from '../half-edge/HalfEdgeMeshIO';
import type { BooleanOptions, BooleanResult } from './MeshBoolean';
import type { ExactBooleanJob, ExactBooleanJobResult } from './ExactBoolean';
import type { BooleanOp } from './Recombine';
import type { TrimmedRailRefitReport } from './TrimmedRailRefit';
import { emptyRefitReport } from './RefitReportStart';
import { exactPolicyRefusal } from './ExactBooleanPolicy';

type Entry = (a: HalfEdgeMesh, b: HalfEdgeMesh, options?: BooleanOptions) => BooleanResult;

/**
 * The Boolean entry points a planner calls (Solidify's solidify engine
 * has this shape, and more).
 * @internal
 */
export interface BooleanEngineLike {
    meshUnion: Entry;
    meshDifference: Entry;
    meshIntersection?: Entry;
}

/**
 * One recorded curved call: its key and the job for the worker.
 * @internal
 */
export interface RefineJob {
    key: string;
    job: ExactBooleanJob;
}

/**
 * What a call the record cannot answer yet returns: nothing was computed.
 * A planner reads it as a refusal; the caller never commits a pass that
 * met one (the trace's {@link ExactRefineTrace.misses}).
 * @internal
 */
export const PENDING_RESULT: Extract<BooleanResult, { ok: false }> = Object.freeze({
    ok: false,
    reason: 'unsupported-input',
    detail: sentencesAtLoad(say('boolean.pending')),
});

interface Recorded {
    /** Whether the job's outcome is in. */
    answered: boolean;
    /** The exact result's snapshot, when the engine returned one. */
    exact: { mesh: unknown; ms: number } | null;
    /** The exact-first Boolean run on this thread once the worker refused, kept as a copy. */
    inThread: BooleanResult | null;
    /** What the re-fit reported with it. */
    report: TrimmedRailRefitReport | null;
    /** The engine's refusal (`stage:reason`), when it refused. */
    refusal?: string;
}

/** Keys whose strings are entity ids (a host face, a rail or ruling half-edge): left out of {@link numbersOf}. */
const ID_KEYS = new Set(['railA', 'railB', 'rulingA', 'rulingB']);
const isIdKey = (k: string): boolean => ID_KEYS.has(k) || /Ids?$/.test(k);

/**
 * The numbers, flags and words of a curve's or surface's saved form, in
 * order, with its structure. Strings under an id key are left out (two
 * copies of one curve name different ids); every other string is kept,
 * as it is a discriminator: a trimmed rail's `sourceKind` ('ruled' or
 * 'developable-bezier'), a rail's `type`, a `hold`. Until 2026-11-30
 * every string was left out, so two surfaces differing only there shared
 * a fingerprint.
 */
/**
 * Exported for its test.
 * @internal
 */
export function numbersOf(x: unknown): string {
    const out: string[] = [];
    const walk = (y: unknown, ids: boolean): void => {
        if (typeof y === 'number') out.push(String(y));
        else if (typeof y === 'boolean') out.push(y ? 't' : 'f');
        else if (typeof y === 'string') { if (!ids) out.push(JSON.stringify(y)); }
        else if (y === null) out.push('n');
        else if (Array.isArray(y)) {
            out.push('[');
            for (const z of y) walk(z, ids);
            out.push(']');
        } else if (typeof y === 'object') {
            out.push('{');
            for (const [k, z] of Object.entries(y as Record<string, unknown>)) {
                if (z === undefined || (typeof z === 'string' && isIdKey(k))) continue;
                out.push(`${k}:`);
                walk(z, isIdKey(k));
            }
            out.push('}');
        }
    };
    walk(x, false);
    return `(${out.join(',')})`;
}

/** The rotation of a cycle that reads least: a cycle's text whatever member it was read from. */
function leastRotation(tokens: readonly string[]): string[] {
    const n = tokens.length;
    let best = 0;
    for (let i = 1; i < n; i++) {
        for (let k = 0; k < n; k++) {
            const p = tokens[(i + k) % n], q = tokens[(best + k) % n];
            if (p === q) continue;
            if (p < q) best = i;
            break;
        }
    }
    return [...tokens.slice(best), ...tokens.slice(0, best)];
}

/** A 53-bit string hash (cyrb53). */
function hash53(text: string, seed: number): string {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 2654435761);
        h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * A canonical description of one mesh's geometry and topology, with no
 * ids in it: what the record matches a call's operands by (the planner's
 * operands are rebuilt on each pass, and a copy of a shell already in the
 * mesh is given fresh ids). Every vertex is named by its exact position
 * (the shortest decimal that reads back as the same double); every face
 * by its surface kind and definition and its loops, each loop the cycle
 * of its half-edges' start positions and curves, started at its least
 * member; the faces, the wires and the lone points are sorted. Two meshes
 * share a fingerprint only when they hold the same faces on the same
 * surfaces bounded by the same curves through the same points (coincident
 * vertices aside, which are indistinguishable). The string is hashed
 * (two 53-bit hashes, seeds apart) so the record keeps no copy of it.
 *
 * Until 2026-11-24 the fingerprint was the counts,
 * the sums of the coordinates and their squares, and the face and curve
 * kinds' tallies: any two origin-centered boxes turned a quarter turn
 * apart (two orthogonal cylinders) collided, and the second call was
 * answered with the first call's result.
 */
function fingerprint(m: HalfEdgeMesh): string {
    const pos = (v: Vertex): string => `${v.position.x},${v.position.y},${v.position.z}${v.tol !== undefined ? `~${v.tol}` : ''}`;
    const curveOf = new Map<HalfEdge['curve'], string>();
    const curve = (h: HalfEdge): string => {
        if (h.curve.type === 'line') return h.tol !== undefined ? `~${h.tol}` : '';
        let c = curveOf.get(h.curve);
        if (c === undefined) curveOf.set(h.curve, (c = `${h.curve.type}${numbersOf(edgeCurveToJSON(h.curve))}`));
        // The sense a whole conic is walked (Curve Sense C3): a self-loop
        // walked either way reads the same points and curve otherwise.
        const sense = h.curveForward === undefined ? '' : h.curveForward ? '+' : '-';
        return h.tol !== undefined ? `${c}${sense}~${h.tol}` : `${c}${sense}`;
    };
    const loop = (head: HalfEdge): string => {
        const tokens: string[] = [];
        let h: HalfEdge | null = head;
        for (let i = 0; h && i <= m.halfEdges.size; i++) {
            tokens.push(`${pos(h.vertex)}>${curve(h)}`);
            h = h.next;
            if (h === head) break;
        }
        return leastRotation(tokens).join(';');
    };
    const faces: string[] = [];
    for (const f of m.faces.values()) {
        const surface = f.surface.kind === 'planar' ? 'planar' : `${f.surface.kind}${numbersOf(faceSurfaceToJSON(f.surface))}`;
        const outer = f.outerLoop ? loop(f.outerLoop) : '';
        const inner = f.innerLoops.map(loop).sort();
        faces.push(`${surface}[${outer}]${inner.map((l) => `(${l})`).join('')}`);
    }
    const wires: string[] = [];
    for (const h of m.halfEdges.values()) {
        if (!h.face) wires.push(`${pos(h.vertex)}>${h.twin ? pos(h.twin.vertex) : ''}${curve(h)}`);
    }
    const points: string[] = [];
    for (const v of m.vertices.values()) if (!v.halfEdge) points.push(pos(v));
    const text = `${faces.sort().join('|')}#${wires.sort().join('|')}#${points.sort().join('|')}`;
    return `${m.vertices.size},${m.halfEdges.size},${m.faces.size}:${hash53(text, 0x9e3779b1)}.${hash53(text, 0x85ebca77)}`;
}

function copyMesh(m: HalfEdgeMesh): HalfEdgeMesh {
    return m.clone();
}

function copyResult(r: BooleanResult): BooleanResult {
    return r.ok ? { ...r, mesh: copyMesh(r.mesh) } : { ...r };
}

const copyReport = (r: TrimmedRailRefitReport): TrimmedRailRefitReport => JSON.parse(JSON.stringify(r)) as TrimmedRailRefitReport;

/**
 * See the module doc.
 * @internal
 */
export class ExactRefineTrace {
    private readonly recorded = new Map<string, Recorded>();
    private fresh: RefineJob[] = [];
    private settled = false;
    /** Curved calls answered by an exact result since {@link beginPass}. */
    exactAnswers = 0;
    /** Calls left pending since {@link beginPass}: the pass must not be committed. */
    misses = 0;

    /** Start counting a new pass of the planner. */
    beginPass(): void {
        this.exactAnswers = 0;
        this.misses = 0;
    }

    /** The jobs recorded since the last call, for the worker. */
    takeJobs(): RefineJob[] {
        const out = this.fresh;
        this.fresh = [];
        return out;
    }

    /** Whether jobs wait to be taken. */
    get hasJobs(): boolean {
        return this.fresh.length > 0;
    }

    /**
     * Stop waiting on the exact engine: from now on a curved call the
     * record does not hold runs the base engine's exact-first Boolean at once.
     */
    settle(): void {
        this.settled = true;
        this.fresh = [];
    }

    /**
     * Record what came back for a job: the exact result, or anything else
     * (a refusal, a timeout, a cancel), which the base engine's exact-first
     * Boolean then answers on this thread.
     */
    resolve(key: string, out: (ExactBooleanJobResult & { ms?: number }) | { kind: string }): void {
        const r = this.recorded.get(key);
        if (!r) return;
        r.answered = true;
        if (out.kind === 'exact' && 'mesh' in out) r.exact = { mesh: out.mesh, ms: (out as { ms?: number }).ms ?? 0 };
        else if (out.kind === 'refused' && 'stage' in out) r.refusal = `${out.stage}:${out.reason}`;
    }

    /** Whether any recorded call has an exact answer. */
    get hasExact(): boolean {
        for (const r of this.recorded.values()) if (r.exact) return true;
        return false;
    }

    /**
     * `base` with its curved calls answered from the record, or recorded
     * as jobs (see the module doc). Every other member of `base` is kept.
     */
    engine<E extends BooleanEngineLike>(base: E): E {
        const inThread = (fn: Entry, a: HalfEdgeMesh, b: HalfEdgeMesh, options: BooleanOptions): Recorded => {
            const r = fn.call(base, a, b, { ...options, exactFirst: true });
            return {
                answered: true,
                exact: null,
                inThread: copyResult(r),
                report: options.refitReport ? copyReport(options.refitReport) : null,
            };
        };
        const wrap = (name: 'meshUnion' | 'meshDifference' | 'meshIntersection', op: BooleanOp): Entry => (a, b, options) => {
            const fn = base[name];
            if (!fn) throw new Error(`ExactRefineTrace: the engine has no ${name}.`);
            // A pass already waiting runs no Boolean of its own, but goes on recording the exact-first calls it meets.
            const waiting = this.misses > 0;
            if (!options?.exactFirst) {
                if (!waiting) return fn.call(base, a, b, options);
                this.misses++;
                return PENDING_RESULT;
            }
            const key = `${op}|${fingerprint(a)}|${fingerprint(b)}`;
            let hit = this.recorded.get(key);
            // Settled: a job still out is answered as a refusal would be.
            if (hit && !hit.answered && this.settled) hit.answered = true;
            if (!hit && this.settled) {
                hit = inThread(fn, a, b, options);
                this.recorded.set(key, hit);
                return copyResult(hit.inThread!);
            }
            if (!hit || !hit.answered) {
                this.misses++;
                if (!hit) {
                    this.recorded.set(key, { answered: false, exact: null, inThread: null, report: null });
                    this.fresh.push({ key, job: { op, a: meshToJSON(a), b: meshToJSON(b) } });
                }
                return PENDING_RESULT;
            }
            if (hit.exact) {
                this.exactAnswers++;
                if (options.refitReport) Object.assign(options.refitReport, emptyRefitReport());
                const mesh = new HalfEdgeMesh();
                meshFromJSON(mesh, hit.exact.mesh);
                return { ok: true, mesh, engine: { used: 'exact', exactMs: hit.exact.ms } };
            }
            // A refusal that is a verdict on the result stands: nothing is
            // run again (`ExactBooleanPolicy.ts`).
            const policy = exactPolicyRefusal(hit.refusal);
            if (policy) return { ...policy };
            // The exact engine refused: the whole exact-first Boolean, once,
            // in a pass that is not waiting (a waiting pass runs no Boolean).
            if (!hit.inThread && waiting) {
                this.misses++;
                return PENDING_RESULT;
            }
            if (!hit.inThread) {
                const ran = inThread(fn, a, b, options);
                hit.inThread = ran.inThread;
                hit.report = ran.report;
                return copyResult(hit.inThread!);
            }
            if (options.refitReport && hit.report) Object.assign(options.refitReport, copyReport(hit.report));
            return copyResult(hit.inThread);
        };
        return {
            ...base,
            meshUnion: wrap('meshUnion', 'union'),
            meshDifference: wrap('meshDifference', 'difference'),
            ...(base.meshIntersection ? { meshIntersection: wrap('meshIntersection', 'intersection') } : {}),
        };
    }
}
