/**
 * ADR-110 — the radial ring: the faces around an edge.
 *
 * An edge is one or more USES. A use is a twin pair (`h`, `h.twin`), each
 * half with a face or a free side (`face === null`), which is every edge
 * the kernel holds today. Where three or more faces meet on one edge (a
 * fin standing on a box edge), the edge has more than one use, and
 * `HalfEdge.radialNext` links the face-bearing half-edges of every use in
 * the order their faces are met turning about the edge (ADR-110 D1/D2).
 * `twin` keeps its meaning inside a use, so a box with a fin is still a
 * closed box when walked through `twin`.
 *
 * `radialNext` is stored only on an edge with more than one use. On a
 * one-use edge it is `null` and the ring is implicit: `twin` when both
 * halves have a face, `h` alone when only `h` has one, no ring at all on
 * a free half. `RadialRingCore.radialNextOf` supplies that default, as
 * `VertexRing.ringNext` reads the vertex ring (ADR-109). Phase 1 adds the
 * field, that reader, validator rule 29 ({@link checkRadialRings}) and
 * the save key; nothing makes a second use until phase 4.
 *
 * This module is off the first-paint path: it is reached through
 * `RadialRingCore` (`loadRadialRing`), and registers itself there when it
 * evaluates.
 *
 * @module
 */
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import {
    collectRadialRing, RadialRingCorruption, radialEdgeOpsOrNull, registerRadialRingImpl, type RadialRingImpl,
} from './RadialRingCore';

// Defined in the eager core since phase 2 (the readers walk a stored
// ring); re-exported here, where phase 1 defined them.
export { collectRadialRing, RadialRingCorruption };

/**
 * Whether `h`'s edge carries a stored radial ring (more than one use).
 * Reads the face-bearing half of `h`'s use: a free half stores nothing
 * even on an edge with more than one use.
 *
 * @internal
 */
export function hasStoredRadialRing(h: HalfEdge): boolean {
    return !!h.radialNext || !!h.twin?.radialNext;
}

/**
 * One half-edge per use of `h`'s edge, each running the same way as `h`
 * (from `h`'s origin to `h.vertex`), `h` first. `[h]` on a one-use edge.
 * A use whose face-bearing half runs the other way is given by its twin.
 * Throws {@link RadialRingCorruption} as {@link collectRadialRing} does.
 *
 * @internal
 */
export function usesOfEdge(h: HalfEdge, bound: number, site: string): HalfEdge[] {
    if (!hasStoredRadialRing(h)) return [h];
    const out: HalfEdge[] = [h];
    const seen = new Set<HalfEdge>([h, ...(h.twin ? [h.twin] : [])]);
    for (const m of collectRadialRing(h, bound, site)) {
        if (seen.has(m)) continue;
        const same = m.vertex === h.vertex ? m : m.twin;
        if (!same) continue;
        seen.add(m);
        if (m.twin) seen.add(m.twin);
        out.push(same);
    }
    return out;
}

/**
 * Carry stored radial rings to a copy (`DuplicateEntities`). `copyOf`
 * maps each copied source half-edge to its copy, both halves of every
 * copied pair, with the copies' faces already assigned. Each source ring
 * is restricted to the members whose copies have a face, in the source's
 * radial order; restricting a ring keeps every use's two faces adjacent.
 * When the copied members span more than one use their copies are linked
 * in that order, otherwise the copies keep the implicit one-use ring
 * (`null`): a fin copied without the box it stands on is a sheet. A
 * source ring that does not close is not carried.
 *
 * @internal
 */
export function copyRadialRings(copyOf: ReadonlyMap<HalfEdge, HalfEdge>, bound: number): void {
    const done = new Set<HalfEdge>();
    for (const source of copyOf.keys()) {
        if (!source.radialNext || done.has(source)) continue;
        let ring: HalfEdge[];
        try {
            ring = collectRadialRing(source, bound, 'copyRadialRings');
        } catch (e) {
            if (e instanceof RadialRingCorruption) continue;
            throw e;
        }
        for (const m of ring) done.add(m);
        const copies: HalfEdge[] = [];
        for (const m of ring) {
            const c = copyOf.get(m);
            if (c && c.face) copies.push(c);
        }
        const uses = new Set<HalfEdge>();
        for (const c of copies) uses.add(c.twin && uses.has(c.twin) ? c.twin : c);
        if (uses.size < 2) continue;
        for (let i = 0; i < copies.length; i++) copies[i].radialNext = copies[(i + 1) % copies.length];
        // ADR-110 D6 — the copied uses share one curve, as the source's do
        // (a copy makes one curve object per pair).
        const curve = copies[0].curve;
        for (const c of copies) {
            c.curve = curve;
            if (c.twin) c.twin.curve = curve;
        }
    }
}

/** The two end vertices of `h`'s edge as an unordered key. */
function spanKey(h: HalfEdge): string | null {
    const a = h.twin?.vertex;
    if (!a) return null;
    const b = h.vertex;
    return a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
}

/**
 * Validator rule 29 (ADR-110): every stored radial ring is well formed.
 * Runs only where some half-edge stores `radialNext`, so a mesh with one
 * use per edge (every mesh until phase 4) costs one pass over its
 * half-edges. For each stored ring:
 *
 * - only face-bearing half-edges store `radialNext` (a free half is in no
 *   ring);
 * - every member is a half-edge of the mesh spanning the same two vertices
 *   as the ring's start, in either direction;
 * - every member stores a successor and the ring returns to its start,
 *   with no member met twice;
 * - each use's twin pair is consistent: a member's twin, when it has a
 *   face, is in the same ring, radially next to it (ADR-110 D3);
 * - the ring has more than one use (a one-use edge stores nothing, D9);
 * - every use shares one curve (ADR-110 D6): every member is a line, or
 *   every member holds the same curve object.
 *
 * Angular order about the edge (ADR-110 D2) is not checked yet: it needs
 * the face tangents at the edge, which phase 3's `addEdgeUse` computes.
 *
 * @internal
 */
export function checkRadialRings(mesh: HalfEdgeMesh): string[] {
    const errors: string[] = [];
    const checked = new Set<HalfEdge>();
    const bound = mesh.halfEdges.size + 1;
    for (const [id, h] of mesh.halfEdges) {
        if (!h.radialNext || checked.has(h)) continue;
        const tag = `Radial ring at half-edge ${id}`;
        if (!h.face) {
            errors.push(`${tag}: a free half-edge stores radialNext ${h.radialNext.id} (a free half is in no ring)`);
            checked.add(h);
            continue;
        }
        const span = spanKey(h);
        if (span === null) continue; // rule 1 reports the missing twin
        const members: HalfEdge[] = [];
        const index = new Map<HalfEdge, number>();
        let m: HalfEdge = h;
        let closed = false;
        let broken = false;
        for (let steps = 0; steps <= bound; steps++) {
            index.set(m, members.length);
            members.push(m);
            const n = m.radialNext;
            if (!n) {
                errors.push(`${tag}: member ${m.id} stores no successor (the ring does not close)`);
                broken = true;
                break;
            }
            if (mesh.halfEdges.get(n.id) !== n) {
                errors.push(`${tag}: the successor ${n.id} of ${m.id} is not a half-edge of the mesh`);
                broken = true;
                break;
            }
            if (n === h) { closed = true; break; }
            if (index.has(n)) {
                errors.push(`${tag}: member ${n.id} is met twice (the ring does not return to its start)`);
                broken = true;
                break;
            }
            if (spanKey(n) !== span) {
                const a = n.twin?.vertex.id ?? '?';
                errors.push(`${tag}: member ${n.id} spans ${a}–${n.vertex.id}, not the edge's two vertices`);
                checked.add(n);
                broken = true;
                break;
            }
            if (!n.face) {
                errors.push(`${tag}: member ${n.id} has no face (a free half is in no ring)`);
                broken = true;
                break;
            }
            m = n;
        }
        for (const x of members) checked.add(x);
        if (broken) continue;
        if (!closed) {
            errors.push(`${tag}: the ring does not close within ${bound} steps`);
            continue;
        }
        const n = members.length;
        const uses = new Set<HalfEdge>();
        for (let i = 0; i < n; i++) {
            const x = members[i];
            const t = x.twin;
            if (!t || t.twin !== x) continue; // rule 1 reports
            if (!uses.has(t)) uses.add(x);
            if (t.face) {
                const j = index.get(t);
                if (j === undefined) {
                    errors.push(`${tag}: member ${x.id}'s twin ${t.id} has a face but is not in the ring`);
                } else if ((i + 1) % n !== j && (j + 1) % n !== i) {
                    errors.push(`${tag}: the use ${x.id} / ${t.id} pairs two faces that are not radially next to each other`);
                }
            }
        }
        if (uses.size < 2) {
            errors.push(`${tag}: the stored ring has one use (a one-use edge stores no radialNext)`);
        }
        // Phase 3: the members are met in order turning about the edge
        // (ADR-110 D2), in one sense or the other (a ring of three is in
        // order either way unless two faces tie).
        // (The angle reader is in the operations module; a ring is stored
        // only once that has loaded, a document's load starts both.)
        const ops = n >= 3 ? radialEdgeOpsOrNull() : null;
        if (ops && ops.radialSense(mesh, members) === 0) {
            errors.push(`${tag}: its members are not in angular order about the edge (or two faces leave it at one angle)`);
        }
        const curved = members.find((x) => x.curve.type !== 'line');
        if (curved && members.some((x) => x.curve !== curved.curve)) {
            errors.push(`${tag}: its uses do not share one curve`);
        }
    }
    return errors;
}

/**
 * What this module registers in `RadialRingCore`.
 * @internal
 */
export const RADIAL_RING_IMPL: RadialRingImpl = { checkRadialRings, copyRadialRings };

registerRadialRingImpl(RADIAL_RING_IMPL);
