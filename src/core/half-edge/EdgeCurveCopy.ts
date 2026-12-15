/**
 * A curve record (or a face's surface record) is never written in place once
 * a half-edge (a face) holds it: a
 * write to it is a NEW record assigned to every half-edge of the edge
 * (`setEdgeCurve`), which the change journal records (ADR-120 P2). The
 * kernel's own test run freezes each record as it is assigned
 * (`KernelJournal.ts`), so a write in place throws where it is made.
 *
 * This module is how a writer gets a record it may change: a deep copy of
 * the one it holds, to change and then assign.
 */
import { Vector3 } from '../math/linear';
import { JournalRecord } from './KernelJournal';
import { bindSurfaceTrimHost, surfaceTrimHostCache, type EdgeCurve, type SurfaceTrim } from './EdgeCurve';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { setEdgeCurve } from './RadialRingCore';
import type { WritableRecord } from '../math/Writable';

/**
 * A deep copy of a curve record (an `EdgeCurve`, a parametric trim, or
 * any value one holds) that shares nothing with it but the mesh entities
 * it names, which it keeps. A value the record holds twice is copied once
 * and held twice, as in the original. Every point is a plain `Vector3`.
 * @internal
 */
export function copyCurveRecord<T>(record: T): WritableRecord<T> {
    const copies = new Map<object, unknown>();
    const copy = copyValue(record, copies) as WritableRecord<T>;
    keepBindings(copies);
    return copy;
}

/** A copied surface trim keeps the host its original was bound to. */
function keepBindings(copies: Map<object, unknown>): void {
    for (const [was, copy] of copies) {
        if ((was as { type?: unknown }).type !== 'surface-trim') continue;
        const host = surfaceTrimHostCache(was as SurfaceTrim);
        if (host) bindSurfaceTrimHost(copy as SurfaceTrim, host);
    }
}

/** A mesh entity a record names (a rail half-edge), journaled or a plain record. */
function isMeshEntity(v: object): boolean {
    return v instanceof JournalRecord || 'twin' in v || 'outerLoop' in v || 'halfEdge' in v;
}

function copyValue(v: unknown, copies: Map<object, unknown>): unknown {
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof JournalRecord || isMeshEntity(v)) return v;
    const done = copies.get(v);
    if (done !== undefined) return done;
    if (v instanceof Vector3) {
        const c = new Vector3(v.x, v.y, v.z);
        copies.set(v, c);
        return c;
    }
    if (ArrayBuffer.isView(v)) {
        const c = (v as unknown as { slice(): unknown }).slice();
        copies.set(v, c);
        return c;
    }
    if (Array.isArray(v)) {
        const c: unknown[] = new Array(v.length);
        copies.set(v, c);
        for (let i = 0; i < v.length; i++) c[i] = copyValue(v[i], copies);
        return c;
    }
    const c = Object.create(Object.getPrototypeOf(v) as object | null) as Record<string, unknown>;
    copies.set(v, c);
    for (const k of Object.keys(v)) c[k] = copyValue((v as Record<string, unknown>)[k], copies);
    return c;
}

/**
 * A rewrite of several edges' curves in one pass, for a writer that moves
 * the objects a curve holds (its center, its control points, a surface it
 * holds by value) rather than building a new curve: {@link take} hands it
 * the copy of an edge's curve to move, {@link of} the copy of any object
 * that copy holds (a point it listed before), and {@link commit} assigns
 * every copy to its edges. Curves (and the objects in them) that were one
 * object before are one copy, so a writer that moves each object once
 * still does.
 * @internal
 */
export class CurveRewrite {
    private readonly copies = new Map<object, unknown>();
    private readonly taken = new Map<EdgeCurve, { readonly next: EdgeCurve; readonly at: HalfEdge[] }>();

    /** The copy of `he`'s curve, to write; a line (it holds nothing) as it is. */
    take(he: HalfEdge): WritableRecord<EdgeCurve> {
        const was = he.curve;
        if (was.type === 'line') return was as WritableRecord<EdgeCurve>;
        let t = this.taken.get(was);
        if (t === undefined) {
            t = { next: copyValue(was, this.copies) as EdgeCurve, at: [] };
            if (was.type === 'surface-trim') keepBindings(new Map([[was, t.next]]));
            this.taken.set(was, t);
        }
        t.at.push(he);
        return t.next as WritableRecord<EdgeCurve>;
    }

    /** The copy of `o`, an object a taken curve holds; `o` itself when no taken curve holds it. */
    of<T>(o: T): WritableRecord<T> {
        if (o === null || typeof o !== 'object') return o as WritableRecord<T>;
        const c = this.copies.get(o as object);
        return (c === undefined ? o : c) as WritableRecord<T>;
    }

    /** Replace each entry of `list` by its copy ({@link of}), in place. */
    remap<T>(list: T[]): void {
        for (let i = 0; i < list.length; i++) list[i] = this.of(list[i]) as T;
    }

    /** Whether `c` is a curve some edge was handed by {@link take}. */
    has(c: EdgeCurve): boolean {
        return this.taken.has(c);
    }

    /** Assign each copy to every half-edge of the edges it was taken from. */
    commit(): void {
        for (const { next, at } of this.taken.values()) {
            for (const he of at) if (he.curve !== next) setEdgeCurve(he, next);
        }
    }
}

/**
 * Write `he`'s curve: `write` changes a copy of it, which is then assigned
 * to every half-edge of the edge. Returns the copy.
 * @internal
 */
export function rewriteEdgeCurve<C extends EdgeCurve = EdgeCurve>(he: HalfEdge, write: (copy: WritableRecord<C>) => void): C {
    const copy = copyCurveRecord(he.curve as C);
    write(copy);
    // The written copy is a `C` again once it is assigned: read-only from here.
    const curve = copy as unknown as C;
    setEdgeCurve(he, curve);
    return curve;
}

/**
 * Write `face`'s surface the same way: `write` changes a copy of it, which
 * is then assigned to the face (a surface record is never written in
 * place either). Returns the copy.
 * @internal
 */
export function rewriteFaceSurface<S extends Face['surface'] = Face['surface']>(face: Face, write: (copy: WritableRecord<S>) => void): S {
    const copy = copyCurveRecord(face.surface as S);
    write(copy);
    const surface = copy as unknown as S;
    face.surface = surface;
    return surface;
}
