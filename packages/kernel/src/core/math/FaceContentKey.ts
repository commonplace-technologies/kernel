/**
 * ADR-108 K2 — a face's content key: every value its face model reads, in
 * reading order (`FaceModelCache.ts` says what is on it and why). Its
 * own module, light on imports, so a reader on first paint (the
 * viewport's tessellation, `KernelTessellation.ts`) can key faces without
 * the face-model readers coming with it.
 * @internal
 */
import { Vector3, isVector3 } from './linear';
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';
import { surfaceTrimHostCache } from '../half-edge/EdgeCurve';
import { hasRails } from '../half-edge/FaceSurface';
import { developedArcImplOrNull, selfLoopTrimForward } from '../half-edge/DevelopedArcCore';
import { trimmedRailImplOrNull } from '../half-edge/TrimmedRailCore';
import { surfaceIntersectionImplOrNull } from '../half-edge/SurfaceIntersectionCore';
import { MAX_BOUNDARY_WALK_STEPS } from '../half-edge/FaceBounds';
import { selfLoopArcForward } from '../half-edge/EdgeTessellation';
import type { IntersectCurveFaceOptions } from './CurveSurfaceIntersection';

/** A host reached through a trim, through a trim, …: deeper than this is not read by value. */
const MAX_HOST_DEPTH = 4;
/** Nested plain data deeper than this is not read by value. */
const MAX_VALUE_DEPTH = 8;
/** A key longer than this is not kept. */
const MAX_KEY_VALUES = 50_000;

// ─── The key ─────────────────────────────────────────────────────────

/** Marks on the key: they keep two different shapes from reading as the same list. */
const M = {
    face: 'F', faceSeen: 'F*', edge: 'E', loop: 'L', loopEnd: 'L.', open: 'L?', vec: 'V', arr: 'A', obj: '{', objEnd: '}',
} as const;

/**
 * Writes a face's key, value by value (see `FaceModelCache.ts` for what
 * goes on it).
 * @internal
 */
export class KeyWriter {
    readonly out: unknown[] = [];
    ok = true;
    protected count = 0;
    protected hostDepth = 0;
    protected readonly seen = new Set<Face>();

    push(x: unknown): void {
        if (this.count >= MAX_KEY_VALUES) { this.ok = false; return; }
        this.count++;
        this.take(x);
    }

    /** Where a value goes: onto the list. */
    protected take(x: unknown): void {
        this.out.push(x);
    }

    /** Plain data, by value: numbers, strings, `Vector3`s, arrays, plain objects. */
    value(x: unknown, depth = 0): void {
        if (!this.ok) return;
        if (x === null || x === undefined || typeof x === 'number' || typeof x === 'string' || typeof x === 'boolean') {
            this.push(x);
            return;
        }
        if (isVector3(x)) {
            this.push(M.vec); this.push(x.x); this.push(x.y); this.push(x.z);
            return;
        }
        if (depth >= MAX_VALUE_DEPTH || typeof x !== 'object' || ArrayBuffer.isView(x)) { this.ok = false; return; }
        if (Array.isArray(x)) {
            this.push(M.arr); this.push(x.length);
            // By index: an array iterator a call made a large share of a
            // key's garbage (the key is written at every moment lookup).
            for (let i = 0; i < x.length; i++) this.value(x[i], depth + 1);
            return;
        }
        const proto = Object.getPrototypeOf(x);
        if (proto !== Object.prototype && proto !== null) { this.ok = false; return; }
        this.push(M.obj);
        for (const k in x) {
            this.push(k);
            this.value((x as Record<string, unknown>)[k], depth + 1);
        }
        this.push(M.objEnd);
    }

    position(p: Vector3): void {
        this.push(p.x); this.push(p.y); this.push(p.z);
    }

    edge(he: HalfEdge): void {
        if (!this.ok) return;
        const tw = he.twin;
        // `originOf` in the reader: the twin's vertex, else the previous
        // half-edge's, else the half-edge's own.
        const ov = tw?.vertex ?? he.prev?.vertex ?? he.vertex;
        this.push(M.edge); this.push(he); this.push(he.id); this.push(tw); this.push(tw?.id);
        this.push(ov.id); this.position(ov.position);
        this.push(he.vertex.id); this.position(he.vertex.position);
        this.push(tw ? tw.vertex === he.vertex : null);
        this.push(he.next === he);
        const c = he.curve;
        this.value(c);
        // A self-loop arc's walking sense is read off the faces around it
        // (holes, a wall's other rail, the two sides' centroids), which are
        // not on the list: its answer is.
        if (c.type === 'arc' && tw?.vertex === he.vertex) this.push(selfLoopArcForward(he));
        if (c.type === 'surface-trim') {
            const host = surfaceTrimHostCache(c) ?? null;
            this.push(host);
            if (host) this.face(host, false);
            if (tw?.vertex === he.vertex) this.push(selfLoopTrimForward(he));
        }
    }

    /** A face's surface; with `loops`, its loops too. */
    face(face: Face, loops: boolean): void {
        if (!this.ok) return;
        if (this.seen.has(face)) { this.push(M.faceSeen); this.push(face); return; }
        if (this.hostDepth >= MAX_HOST_DEPTH) { this.ok = false; return; }
        this.seen.add(face);
        this.hostDepth++;
        this.push(M.face); this.push(face); this.push(face.id);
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

    loop(start: HalfEdge | null): void {
        this.push(M.loop); this.push(start);
        let h: HalfEdge | null = start;
        for (let i = 0; h && i < MAX_BOUNDARY_WALK_STEPS; i++) {
            this.edge(h);
            if (!this.ok) return;
            h = h.next;
            if (h === start) { this.push(M.loopEnd); return; }
        }
        // Did not close within the cap (or ran off a null `next`): the
        // reader refuses or skips it; the half-edges read so far are on
        // the list, with where the walk stopped.
        this.push(M.open); this.push(h);
    }
}

/**
 * Write `face` as `intersectCurveFace` reads it with `opts`: the loaded
 * evaluators, its surface and loops, a `host-patch` host.
 * @internal
 */
export function writeFaceModel(w: KeyWriter, face: Face, opts: IntersectCurveFaceOptions): void {
    w.push(developedArcImplOrNull() !== null);
    w.push(trimmedRailImplOrNull() !== null);
    w.push(surfaceIntersectionImplOrNull() !== null);
    w.face(face, true);
    const s = face.surface;
    if (s.kind === 'host-patch') {
        // The host as `faces` resolves it; the trims' host cache is
        // already on the list, with each host's surface.
        const host = opts.faces?.get(s.hostFaceId) ?? null;
        w.push(host);
        if (host) w.face(host, false);
    }
}

// ─── The digest ──────────────────────────────────────────────────────

const F64 = new Float64Array(1);
const U32 = new Uint32Array(F64.buffer);
/** An object's place in the digest: a serial number, first come first served. */
const SERIALS = new WeakMap<object, number>();
let nextSerial = 1;
/**
 * A long string's serial (ids are most of a key's strings, and hashing
 * one is three dozen steps). Cleared when it grows past {@link MAX_STRING_SERIALS},
 * which gives every string a new serial: every digest then differs from
 * the one before, so a reader re-reads once. Never wrong, only slower.
 */
const STRING_SERIALS = new Map<string, number>();
const MAX_STRING_SERIALS = 1 << 20;

function fmix(h: number): number {
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    return (h ^ (h >>> 16)) >>> 0;
}

/** An array at least this long is folded in by a digest of its own ({@link DigestWriter}): shorter, the look-up costs what the values do. */
const LONG_ARRAY = 16;

/**
 * A key folded into 64 bits of state as it is written, none of it kept.
 *
 * A long array (a patch's control points, its knots) folds in as its own
 * digest, taken once per write however often the key comes to it. The
 * edges round a face share the arrays of the surfaces they carry
 * (`GridSurfaceTwins.ts`), and written out at every mention, the outline
 * of a thread's flank was 20 million values for 5 surfaces, 0.3 s each
 * time its rings were asked for (ABC 00068663). An array holds still
 * while one key is written. Shared or copied, equal arrays fold in alike.
 * @internal
 */
export abstract class DigestWriter extends KeyWriter {
    protected a = 0x811c9dc5;
    protected b = 0x3c6ef372;
    private readonly arrays = new Map<readonly unknown[], { a: number; b: number; count: number }>();

    /** Start a new digest (one writer serves a whole pass: no allocation per entity). */
    begin(): this {
        this.ok = true;
        this.count = 0;
        this.hostDepth = 0;
        this.seen.clear();
        this.arrays.clear();
        this.a = 0x811c9dc5;
        this.b = 0x3c6ef372;
        return this;
    }

    protected mix(x: number): void {
        this.a = Math.imul(this.a ^ x, 0x01000193);
        this.b = Math.imul((this.b + x) ^ (this.b >>> 15), 0x2c1b3c6d);
    }

    override value(x: unknown, depth = 0): void {
        if (!Array.isArray(x) || x.length < LONG_ARRAY) { super.value(x, depth); return; }
        if (!this.ok) return;
        let own = this.arrays.get(x);
        if (own) this.count += own.count;
        else {
            const { a, b, count } = this;
            this.a = 0x811c9dc5;
            this.b = 0x3c6ef372;
            super.value(x, depth);
            own = { a: this.a, b: this.b, count: this.count - count };
            this.arrays.set(x, own);
            this.a = a;
            this.b = b;
        }
        this.mix(0x0c);
        this.mix(own.a);
        this.mix(own.b);
    }
}

/**
 * The same list a face's key is, folded into a number as it is written
 * instead of kept: what a reader that keeps one entry per face of a
 * large model can afford (the viewport's tessellation, which holds every
 * face; a key is about a hundred values a face). Objects fold in as a
 * serial number per object, so equal content in two different objects
 * still differs, as on the list; strings fold in by serial too. Two
 * different lists can collide, with odds of about one in 2^53 per
 * comparison; a reader that must never be wrong (the pick) keeps the list.
 * @internal
 */
export class ContentDigest extends DigestWriter {
    protected override take(x: unknown): void {
        switch (typeof x) {
            case 'number':
                F64[0] = x;
                this.mix(U32[0]);
                this.mix(U32[1]);
                return;
            case 'string': {
                if (x.length <= 8) {
                    // A mark or a property name: cheaper to hash than to look up.
                    this.mix(0x5354 ^ x.length);
                    for (let i = 0; i < x.length; i++) this.mix(x.charCodeAt(i));
                    return;
                }
                let serial = STRING_SERIALS.get(x);
                if (serial === undefined) {
                    if (STRING_SERIALS.size >= MAX_STRING_SERIALS) STRING_SERIALS.clear();
                    STRING_SERIALS.set(x, serial = nextSerial++);
                }
                this.mix(0x0a);
                this.mix(serial);
                return;
            }
            case 'boolean':
                this.mix(x ? 0xb1 : 0xb0);
                return;
            case 'undefined':
                this.mix(0x0d);
                return;
            case 'object':
                if (x === null) { this.mix(0x0e); return; }
                break;
            default:
                this.ok = false;
                return;
        }
        let serial = SERIALS.get(x as object);
        if (serial === undefined) SERIALS.set(x as object, serial = nextSerial++);
        this.mix(0x0b);
        this.mix(serial);
    }

    /** Write `face` as its key does (surface, loops, host, loaded evaluators). */
    faceModel(face: Face, opts: IntersectCurveFaceOptions): this {
        writeFaceModel(this, face, opts);
        return this;
    }

    /** The digest of what was written, or `null` when something could not be read by value. */
    result(): number | null {
        return this.ok ? fmix(this.a) * 0x200000 + (fmix(this.b) >>> 11) : null;
    }
}

