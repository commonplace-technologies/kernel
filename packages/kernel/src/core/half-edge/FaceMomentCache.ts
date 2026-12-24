/**
 * A face's moments (`SurfaceMoments.ts`), measured once per face content
 * and reused wherever the same face turns up again: in the next
 * validation of the same mesh, in a copy of it (a Boolean's operands are
 * copied before they are cut, and most of the result's faces are the
 * operands' faces unchanged), and in the next edit's result.
 *
 * A closed shell's volume (validator rule 10), the exact Boolean's turned
 * face check and the mass properties all sum every face's moments, and a
 * curved face's moments are its surface integrated over its trimmed
 * region: two tilings and a Richardson step, each trim edge's pre-image
 * solved point by point. Measured on the NIST parts, that was most of a
 * validation's time, repeated on faces no edit had touched.
 *
 * ## The key: what the measure reads, by value
 *
 * The key is a digest of every value the face's measure reads (the
 * `FaceContentKey` writer's list, `FaceModelCache.ts` explains it): the
 * surface descriptor by deep value, each loop edge's end positions, curve
 * by deep value, parametric trim, tolerance and walking sense, a
 * `surface-trim`'s host surface, a `host-patch`'s host face, and which
 * lazy evaluators are loaded (a face measured before its evaluator loads
 * falls back to the viewport's triangles). Unlike the face-model key it
 * leaves out object identity and entity ids, which the measure does not
 * read: that is what lets a copy hit. Anything the writer cannot read by
 * value makes the face uncacheable: it is measured fresh.
 *
 * Two digests collide with odds of about one in 2^64 per pair.
 *
 * ## The origin
 *
 * Moments depend on the origin they are taken about. Each face is
 * measured about its own first corner (its content, so a copy agrees)
 * and moved to the caller's origin exactly ({@link translateMoments}).
 *
 * `CPT_FACE_MOMENT_CACHE=0` turns the cache off (every read measures);
 * `CPT_VERIFY_FACE_MOMENTS=1` re-measures every hit and throws when it
 * disagrees, to check the key is complete.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import { KeyWriter } from '../math/FaceContentKey';
import { hasRails } from './FaceSurface';
import { surfaceTrimHostCache } from './EdgeCurve';
import { developedArcImplOrNull, selfLoopTrimForward } from './DevelopedArcCore';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { gridPatchImplOrNull } from './TrimmedPatchCore';
import { surfaceIntersectionImplOrNull } from './SurfaceIntersectionCore';
import { rimSidesOf } from './SharedRimPoint';
import { selfLoopArcForward } from './EdgeTessellation';
import { MOMENT_COUNT, translateMoments, type SurfaceMoments } from './SurfaceMoments';
import { hostEnvVar } from '../hostEnvironment';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';

/** Faces kept; the oldest read goes first past this (about 0.5 KB each). */
const MAX_ENTRIES = 50_000;

interface Entry {
    /** The origin the moments are about. */
    readonly at: readonly [number, number, number];
    readonly m: SurfaceMoments;
}

const ENTRIES = new Map<string, Entry>();

/**
 * Which measure an entry holds, each kept apart: the face's own surface
 * (`exact`), the only one so far.
 * @internal
 */
export type MomentKind = 'exact';

/**
 * Hits and misses, for the tests and the bench.
 * @internal
 */
export const FACE_MOMENT_CACHE_STATS = { hits: 0, misses: 0, uncacheable: 0 };

let enabled = hostEnvVar('CPT_FACE_MOMENT_CACHE') !== '0';

/**
 * Turn the cache off (every read measures) or on; off also empties it.
 * For the tests and the bench.
 * @internal
 */
export function setFaceMomentCacheEnabled(on: boolean): void {
    enabled = on;
    if (!on) ENTRIES.clear();
}

const verify = hostEnvVar('CPT_VERIFY_FACE_MOMENTS') === '1';
/** A re-measured hit agrees with its entry to this fraction of the largest entry (rounding: the same routes, the same samples). */
const VERIFY_REL = PARAM_RESOLUTION;

/**
 * `measure(mesh, face, o)` about `origin`, taken from the cache when the
 * face reads as one measured before by the same `kind` of measure.
 * `measure` must be a function of what the key reads; the result is the
 * caller's to keep.
 * @internal
 */
export function cachedFaceMoments(
    mesh: HalfEdgeMesh, face: Face, origin: Vector3,
    measure: (mesh: HalfEdgeMesh, face: Face, origin: Vector3) => SurfaceMoments,
    kind: MomentKind,
): SurfaceMoments {
    const content = enabled ? faceMomentKey(mesh, face) : null;
    const key = content === null ? null : `${kind}:${content}`;
    if (key === null) {
        if (enabled) FACE_MOMENT_CACHE_STATS.uncacheable++;
        return measure(mesh, face, origin);
    }
    let e = ENTRIES.get(key);
    if (e) {
        FACE_MOMENT_CACHE_STATS.hits++;
        // Most recently read last.
        ENTRIES.delete(key);
        ENTRIES.set(key, e);
        if (verify) check(mesh, face, e, measure);
    } else {
        FACE_MOMENT_CACHE_STATS.misses++;
        const c = face.outerLoop?.vertex.position;
        const at: [number, number, number] = c ? [c.x, c.y, c.z] : [0, 0, 0];
        e = { at, m: measure(mesh, face, new Vector3(...at)) };
        ENTRIES.set(key, e);
        if (ENTRIES.size > MAX_ENTRIES) ENTRIES.delete(ENTRIES.keys().next().value as string);
    }
    return translateMoments(e.m.slice(), [e.at[0] - origin.x, e.at[1] - origin.y, e.at[2] - origin.z]);
}

function check(
    mesh: HalfEdgeMesh, face: Face, e: Entry,
    measure: (mesh: HalfEdgeMesh, face: Face, origin: Vector3) => SurfaceMoments,
): void {
    const fresh = measure(mesh, face, new Vector3(...e.at));
    let scale = 0;
    for (let i = 0; i < MOMENT_COUNT; i++) scale = Math.max(scale, Math.abs(fresh[i]));
    for (let i = 0; i < MOMENT_COUNT; i++) {
        if (Math.abs(fresh[i] - e.m[i]) > VERIFY_REL * scale) {
            throw new Error(`FaceMomentCache: face ${face.id} hit a key measured otherwise (entry ${i}: ${e.m[i]} cached, ${fresh[i]} now)`);
        }
    }
}

// ─── The key ─────────────────────────────────────────────────────────

/** The key of `face`'s measure, or `null` when some value it reads cannot be read by value. */
function faceMomentKey(mesh: HalfEdgeMesh, face: Face): string | null {
    const w = WRITER.begin();
    w.push(developedArcImplOrNull() !== null);
    w.push(trimmedRailImplOrNull() !== null);
    w.push(gridPatchImplOrNull() !== null);
    w.push(surfaceIntersectionImplOrNull() !== null);
    w.face(face, true);
    const s = face.surface;
    if (s.kind === 'host-patch') {
        const host = mesh.faces.get(s.hostFaceId) ?? null;
        w.push(host !== null);
        if (host) w.face(host, false);
    }
    // A chord edge between a curved face and a face of another surface is
    // read as the curve both hold (`SharedRimPoint.ts`): the face across
    // is read too (a flat one's plane is its corners').
    for (const head of face.outerLoop ? [face.outerLoop, ...face.innerLoops] : face.innerLoops) {
        let h: HalfEdge | null = head;
        for (let k = 0; h && k < MAX_LOOP_EDGES; k++, h = h.next) {
            const across = rimSidesOf(h) ? h.twin?.face : null;
            if (across) w.face(across, across.surface.kind === 'planar');
            if (h.next === head) break;
        }
    }
    return w.result();
}

/**
 * The face-content writer without object identity and ids, folded into
 * two 32-bit digests as it is written.
 */
class ValueDigest extends KeyWriter {
    private a = 0;
    private b = 0;
    /** A copy's faces may share their records otherwise than the mesh's do: every value is written, each time. */
    protected override readonly written = null;

    begin(): this {
        this.ok = true;
        this.count = 0;
        this.hostDepth = 0;
        this.seen.clear();
        this.a = 0x811c9dc5;
        this.b = 0x3c6ef372;
        return this;
    }

    /**
     * Every value, however many: a digest keeps none of them, so the
     * list writer's length cap (which bounds a kept key's memory) does
     * not apply. A trimmed patch read from a file can carry more than it
     * allows, and that face, the costliest to measure, was measured
     * afresh at every read.
     */
    override push(x: unknown): void {
        this.count++;
        this.take(x);
    }

    private mix(x: number): void {
        this.a = Math.imul(this.a ^ x, 0x01000193);
        this.b = Math.imul((this.b + x) ^ (this.b >>> 15), 0x2c1b3c6d);
    }

    protected override take(x: unknown): void {
        switch (typeof x) {
            case 'number':
                F64[0] = x;
                this.mix(U32[0]);
                this.mix(U32[1]);
                return;
            case 'string':
                this.mix(0x5354 ^ x.length);
                for (let i = 0; i < x.length; i++) this.mix(x.charCodeAt(i));
                return;
            case 'boolean':
                this.mix(x ? 0xb1 : 0xb0);
                return;
            case 'undefined':
                this.mix(0x0d);
                return;
            case 'object':
                // An object's place in the structure is written around it
                // (marks, lengths); its identity is not read.
                this.mix(x === null ? 0x0e : 0x0b);
                return;
            default:
                this.ok = false;
        }
    }

    /** Plain data, typed arrays included (a trim's or a patch's samples). */
    override value(x: unknown, depth = 0): void {
        if (!this.ok) return;
        if (ArrayBuffer.isView(x) && !(x instanceof DataView)) {
            const arr = x as unknown as ArrayLike<number>;
            this.push('T'); this.push(arr.length);
            for (let i = 0; i < arr.length; i++) this.push(arr[i]);
            return;
        }
        if (x !== null && typeof x === 'object' && !Array.isArray(x) && !(x instanceof Vector3)) {
            const proto = Object.getPrototypeOf(x);
            if (proto === Object.prototype || proto === null) {
                // Keys in sorted order: a record read back from a save
                // holds the same fields, not always in the same order.
                if (depth >= MAX_VALUE_DEPTH) { this.ok = false; return; }
                const rec = x as Record<string, unknown>;
                this.push('{');
                for (const k of Object.keys(rec).sort()) {
                    // A cache a reader fills in (a NURBS face's `cachedPatches`)
                    // is derived from the fields beside it; a copy has none yet.
                    if (rec[k] === undefined || k.startsWith('cached')) continue;
                    this.push(k);
                    this.value(rec[k], depth + 1);
                }
                this.push('}');
                return;
            }
        }
        super.value(x, depth);
    }

    /** As the face-model key writes an edge, without the objects and ids. */
    override edge(he: HalfEdge): void {
        if (!this.ok) return;
        const tw = he.twin;
        const ov = tw?.vertex ?? he.prev?.vertex ?? he.vertex;
        this.push('E');
        this.position(ov.position);
        this.position(he.vertex.position);
        this.push(tw !== null);
        this.push(tw ? tw.vertex === he.vertex : null);
        this.push(he.next === he);
        this.push(he.tol ?? null);
        this.push(ov.tol ?? null);
        this.push(he.vertex.tol ?? null);
        const c = he.curve;
        this.value(c);
        this.value(he.paramTrim ?? null);
        if (c.type === 'arc' && tw?.vertex === he.vertex) this.push(selfLoopArcForward(he));
        if (c.type === 'surface-trim') {
            const host = surfaceTrimHostCache(c) ?? null;
            this.push(host !== null);
            if (host) this.face(host, false);
            if (tw?.vertex === he.vertex) this.push(selfLoopTrimForward(he));
        }
    }

    /** As the face-model key writes a face, without the objects and ids. */
    override face(face: Face, loops: boolean): void {
        if (!this.ok) return;
        if (this.seen.has(face)) { this.push('F*'); return; }
        if (this.hostDepth >= MAX_HOST_DEPTH) { this.ok = false; return; }
        this.seen.add(face);
        this.hostDepth++;
        this.push('F');
        const s = face.surface;
        if (hasRails(s)) {
            this.push(s.kind);
            this.edge(s.railA);
            this.edge(s.railB);
        } else {
            this.value(s);
        }
        if (loops) {
            this.loop(face.outerLoop);
            this.push(face.innerLoops.length);
            for (const st of face.innerLoops) this.loop(st);
        }
        this.hostDepth--;
    }

    /** The digest, or `null` when something could not be read by value. */
    result(): string | null {
        return this.ok ? `${(this.a >>> 0).toString(36)}.${(this.b >>> 0).toString(36)}.${this.count}` : null;
    }
}

/** Edges of one loop read for the faces across, at most. */
const MAX_LOOP_EDGES = 1 << 16;

/** A host reached through a trim, through a trim, …: deeper than this is not read by value. */
const MAX_HOST_DEPTH = 4;
/** Nested plain data deeper than this is not read by value (as the face-model key). */
const MAX_VALUE_DEPTH = 8;
const F64 = new Float64Array(1);
const U32 = new Uint32Array(F64.buffer);
const WRITER = new ValueDigest();
const CURVE_WRITER = new ValueDigest();

/**
 * An edge curve's digest by value, as this key writes an edge's curve
 * (no object identity), or `null` when some value of it cannot be read by
 * value. For a cache of what a self-contained curve's evaluator gives
 * (`CurvedEdgeOps.halfEdgeCurveMidpoint`).
 * @internal
 */
export function curveValueDigest(curve: EdgeCurve): string | null {
    const w = CURVE_WRITER.begin();
    w.value(curve);
    return w.result();
}
