/**
 * MeshReverse — face and free-sheet winding reversal.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { hasRails } from './FaceSurface';
import { collectVertexFans, edgeStoresRadialRing, requireRadialEdgeOps } from './RadialRingCore';
import { collectVertexRing, isDetachedWire, threadVertexFromRing, writeRingFromThreading } from './VertexRing';
import type { HalfEdgeMesh, Vertex, HalfEdge, Face } from './HalfEdgeMesh';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { flatFaceNormal, wireInFaceAt } from './FaceRegion';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';

/**
 * Reverses the winding of a face's outer loop (and every inner loop,
 * per ADR-006 orientation convention). If the face belongs to a 2D
 * sheet component with neighbors reachable through its inner loops
 * (e.g. an annulus face whose hole contains a plug face), the whole
 * component is reversed atomically so orientation stays consistent
 * across the shared edges.
 *
 * **Scope.** Works for faces on a 2D sheet — a flat polygonal region
 * with a well-defined outer boundary that faces `null` (exposed
 * boundary, not glued to another 3D face). For faces that belong to
 * a 3D solid (e.g. the top cap of an extruded box, where every outer-
 * loop edge's twin belongs to a side face), this throws; flipping the
 * whole solid's worth of faces would turn the solid inside-out, which
 * is never a user's intent. Offset into a solid is a different
 * operation and needs a separate implementation.
 *
 * **Mechanics.**
 *
 * 1. **Precondition check** — every outer-loop twin of the target
 *    face must be boundary (`twin.face === null`). This is what
 *    distinguishes a free 2D face from a face-in-a-solid.
 * 2. **BFS the component** — starting at the target, walk outer and
 *    inner loops and queue any face reachable through a non-null
 *    twin. For a plain rectangle this finds only the target; for an
 *    annulus, the plug face inside the hole is picked up through the
 *    inner-loop twin; for a nested "island in lake in island", all
 *    three faces are picked up. Every face found in the BFS is
 *    reversed together.
 * 3. **Atomic reversal** — for each component face, the new loop
 *    uses the twins of the old loop in reverse order. Face ownership
 *    and next/prev pointers are rewired consistently across the
 *    whole component. Old-loop edges whose twins weren't claimed by
 *    any component face's new loop become boundary; for a 2D sheet
 *    this is exactly the sheet's outer boundary, and the old loop's
 *    next/prev chain is already the correct walk for the reversed
 *    boundary (same argument as the single-face case).
 * 4. **Surface reference fixup** — ruled-surface rails are redirected
 *    from the old edges (now boundary or owned by a different face)
 *    to their twins (owned by the reversed face).
 *
 * Primary use: the extrude tool calls this at commit time when the user
 * dragged against the source face's normal. Re-extruding
 * from the reversed face with a positive distance produces a solid
 * whose top and side faces have outward-pointing normals regardless
 * of drag direction. Annuluses: the plug inside the
 * hole is reversed alongside the annulus, so extruding a donut on
 * the ground gives a tube with correctly-oriented outer walls, inner
 * walls, and cap — with the plug left behind at the original plane.
 *
 * Throws if the target face's outer loop has any non-boundary twin.
 *
 * @internal
 */
export function reverseFaceWinding(mesh: HalfEdgeMesh, face: Face): void {
    // Every loop walk below is bounded (see
    // warnStepCapExceeded). All four walks run BEFORE the first
    // mutation (ownership clearing / rewiring), so on cap overrun
    // the safe bail is to abandon the whole reversal untouched —
    // the extrude commit proceeds with the un-flipped face rather
    // than rewiring from a corrupted (rho-shaped) loop collection.
    const maxSteps = mesh.halfEdges.size + 1;

    // 1. Precondition: target face's outer-loop twins must all be
    //    boundary. This is the sheet-vs-solid discriminator.
    //
    //    A wire drawn on the face (a slit, ADR-109 phase 4) is in no
    //    face loop, so it is not seen here.
    if (face.outerLoop) {
        let h: HalfEdge = face.outerLoop;
        let steps = 0;
        do {
            if (!h.twin) {
                throw new Error('reverseFaceWinding: edge has no twin');
            }
            if (h.twin.face !== null) {
                throw new Error(
                    'reverseFaceWinding: face is part of a 3D solid ' +
                    '(outer loop has non-boundary twin). Flipping a face ' +
                    'within a solid via mesh helper would invert the whole ' +
                    'solid. Offset semantics are a separate operation.'
                );
            }
            h = h.next!;
            if (++steps > maxSteps) {
                mesh.warnStepCapExceeded(
                    /* internal */ `reverseFaceWinding: face ${face.id} precondition ` +
                    'outer loop', maxSteps);
                return;
            }
        } while (h !== face.outerLoop);
    }

    reverseSheetFrom(mesh, face);
}

/**
 * Reverse the winding of the free sheet that `face` belongs to: the
 * faces reached from it through shared edges, all of them together.
 * A free sheet is one whose every boundary edge has no face on its
 * other side (a wire side), so turning it over moves no other face. A
 * closed shell that touches no other face is free in the same sense
 * (it has no boundary at all) and is turned over whole.
 *
 * Unlike {@link reverseFaceWinding}, `face` itself need not touch the
 * sheet's outline (a triangle of a rectangle split by a diagonal), and
 * nothing throws: returns `false`, mesh untouched, when the sheet is
 * not free (an edge or a vertex of it is shared with a face outside
 * it, or an edge has more than two uses), and `true` once reversed.
 *
 * Used when a closing loop needs the opposite winding of a sheet drawn
 * on its own (`SheetReorientation.ts`, `FreeFaceWinding.ts`). With
 * `acrossCorners`, a sheet that meets other faces only at corners is
 * turned over too (those callers only: the ring at such a corner keeps
 * its gaps, not their geometric places).
 * @internal
 */
export function reverseFreeSheet(mesh: HalfEdgeMesh, face: Face, acrossCorners = false): boolean {
    const bound = mesh.halfEdges.size + 1;
    const sheet = new Set<Face>();
    const queue: Face[] = [face];
    const loopsOf = (f: Face): HalfEdge[] => {
        const out: HalfEdge[] = [];
        for (const start of [f.outerLoop, ...f.innerLoops]) {
            if (!start) continue;
            let h: HalfEdge = start;
            let steps = 0;
            do {
                out.push(h);
                if (!h.next || ++steps > bound) return [];
                h = h.next;
            } while (h !== start);
        }
        return out;
    };
    const halfEdges: HalfEdge[] = [];
    while (queue.length > 0) {
        const f = queue.pop()!;
        if (sheet.has(f)) continue;
        sheet.add(f);
        const loop = loopsOf(f);
        if (loop.length === 0) return false;
        for (const h of loop) {
            if (!h.twin || h.radialNext !== null || h.twin.radialNext !== null) return false;
            halfEdges.push(h);
            if (h.twin.face && !sheet.has(h.twin.face)) queue.push(h.twin.face);
        }
    }
    // A vertex of the sheet that carries a face not in it is a corner the
    // sheet shares by a point only (two triangles meeting at an apex):
    // turned over in place when the sheet's edges there are one run of the
    // ring with a gap on each side ({@link sheetRunAt}); refused otherwise.
    const seen = new Set<Vertex>();
    for (const h of halfEdges) {
        const v = h.vertex;
        if (seen.has(v)) continue;
        seen.add(v);
        const fans = collectVertexFans(v, bound, 'reverseFreeSheet');
        if (fans.length !== 1) return false;
        if (fans[0].some((out) => touchesFaceOutside(out, sheet)) && !(acrossCorners && sheetRunAt(mesh, fans[0], sheet))) return false;
    }
    reverseSheetFrom(mesh, face);
    // A surface carried by value faces the way its own parameters say, not
    // the way the loop runs: turned with the loops (a ruled face's rails are
    // its half-edges, and follow them).
    for (const f of sheet) f.surface = turnedOverByValue(f.surface);
    return true;
}

/**
 * `s` facing the other way, where it is carried by value: a rail pair's
 * side is read off which rail is first, a trimmed patch's off its flag.
 * Any other kind is returned as it is.
 * @internal
 */
export function turnedOverByValue(s: Face['surface']): Face['surface'] {
    if (s.kind === 'trimmed-rail') return { ...s, rails: { railA: s.rails.railB, railB: s.rails.railA } };
    if (s.kind === 'trimmed-patch') return { ...s, reversed: !s.reversed };
    return s;
}

/** Whether `out` or its twin bounds a face that is not in `sheet`. */
function touchesFaceOutside(out: HalfEdge, sheet: ReadonlySet<Face>): boolean {
    return [out, out.twin].some((g) => g !== null && g.face !== null && !sheet.has(g.face));
}

/** Whether `out` or its twin bounds a face of `sheet`. */
function touchesSheet(out: HalfEdge, sheet: ReadonlySet<Face>): boolean {
    return [out, out.twin].some((g) => g !== null && g.face !== null && sheet.has(g.face));
}

/**
 * At a corner the sheet shares with faces outside it by a point only, the
 * ring `ring` (in `rotationNext` order) rotated so that the sheet's edges
 * come first, as `{ run, rest }`; `null` when they are not one run of the
 * ring, or the edge at either end of it bounds a face outside the sheet
 * on the side away from it (the sheet is then joined there by more than
 * a point). Turning the sheet over reverses the run in place: the rest of
 * the ring, and the gaps either side of the run, stay where they are. A
 * loose line drawn into a face of the sheet from the corner, to a point of
 * its own, is in the run.
 */
function sheetRunAt(mesh: HalfEdgeMesh, ring: readonly HalfEdge[], sheet: ReadonlySet<Face>): { run: HalfEdge[]; rest: HalfEdge[] } | null {
    const n = ring.length;
    const lineIn = (e: HalfEdge): boolean => isDetachedWire(e) && e.twin!.rotationNext === e.twin && [...sheet].some((f) => wireInFaceAt(mesh, e, f));
    const inRun = new Set(ring.filter((e) => touchesSheet(e, sheet) || lineIn(e)));
    const ins = ring.map((e) => inRun.has(e));
    const start = ins.findIndex((x, i) => x && !ins[(i - 1 + n) % n]);
    if (start < 0) return null;
    const rotated = [...ring.slice(start), ...ring.slice(0, start)];
    const k = rotated.findIndex((e) => !inRun.has(e));
    if (k < 0) return null;
    const run = rotated.slice(0, k), rest = rotated.slice(k);
    if (rest.some((e) => inRun.has(e))) return null;
    if (run.some((e) => touchesFaceOutside(e, sheet))) return null;
    return { run, rest };
}

/** Whether the detached wire `w`, straight, leaves the plane of every one of `faces`, all flat. */
function leavesFacePlanes(mesh: HalfEdgeMesh, w: HalfEdge, faces: readonly Face[]): boolean {
    if (!isDetachedWire(w) || w.curve.type !== 'line' || faces.length === 0) return false;
    const u = w.twin!.vertex.position, d = w.vertex.position.clone().sub(u);
    const band = planarityBand(scaleFor([u, w.vertex.position]), getPlanarityRel());
    return faces.every((f) => {
        const n = flatFaceNormal(mesh, f);
        return n !== null && Math.abs(d.dot(n)) > band;
    });
}

/** `ring` reversed, but for each run of edges of `kept`, which stays in its order. */
function turnedRing(ring: readonly HalfEdge[], kept: ReadonlySet<HalfEdge>): HalfEdge[] {
    if (kept.size === 0) return [...ring].reverse();
    // (From an edge that turns, so that no run is cut in two.)
    const k = Math.max(0, ring.findIndex((e) => !kept.has(e)));
    const out: HalfEdge[] = [];
    let run: HalfEdge[] = [];
    for (const e of [...ring.slice(k), ...ring.slice(0, k)].reverse()) {
        if (kept.has(e)) { run.unshift(e); continue; }
        out.push(...run, e);
        run = [];
    }
    return [...out, ...run];
}

/**
 * Steps 2–4 of {@link reverseFaceWinding}: turn over the sheet reached from `face`.
 *
 * @internal
 */
function reverseSheetFrom(mesh: HalfEdgeMesh, face: Face): void {
    const maxSteps = mesh.halfEdges.size + 1;

    // 2. BFS the 2D sheet component: start at the target, queue any
    //    face reached through a non-null twin on outer or inner
    //    loops. The outer loop of the target is entirely boundary so
    //    BFS only descends through inner loops initially; the outer
    //    loops of reached faces (plugs) can themselves reach further
    //    components (e.g. the outer loop of a plug reaches the
    //    containing annulus via the same edges, which are already in
    //    the set — safe).
    const component = new Set<Face>();
    const queue: Face[] = [face];
    // Bounded walk (see warnStepCapExceeded). A cap
    // overrun in any visited loop aborts the whole reversal (set
    // via mesh flag; checked after the BFS drains) — reversing a
    // partially-discovered component would strand its neighbors
    // with inverted twins.
    let capExceeded = false;
    while (queue.length > 0) {
        const f = queue.shift()!;
        if (component.has(f)) continue;
        component.add(f);
        const visit = (start: HalfEdge | null) => {
            if (!start || capExceeded) return;
            let h: HalfEdge = start;
            let steps = 0;
            do {
                if (h.twin && h.twin.face && !component.has(h.twin.face)) {
                    queue.push(h.twin.face);
                }
                h = h.next!;
                if (++steps > maxSteps) {
                    mesh.warnStepCapExceeded(
                        /* internal */ `reverseFaceWinding: face ${f.id} component ` +
                        'BFS loop', maxSteps);
                    capExceeded = true;
                    return;
                }
            } while (h !== start);
        };
        visit(f.outerLoop);
        for (const inner of f.innerLoops) visit(inner);
    }
    if (capExceeded) return;

    // 3. Collect old loops for every component face, then atomically
    //    rewire.
    type LoopSpec = { outer: HalfEdge[]; inners: HalfEdge[][] };
    const oldLoops = new Map<Face, LoopSpec>();
    for (const f of component) {
        const outer: HalfEdge[] = [];
        if (f.outerLoop) {
            let h: HalfEdge = f.outerLoop;
            // Bounded walk (see warnStepCapExceeded).
            // Rewiring from a truncated loop collection would drop
            // edges, so abandon the reversal (nothing mutated yet).
            let steps = 0;
            do {
                outer.push(h);
                h = h.next!;
                if (++steps > maxSteps) {
                    mesh.warnStepCapExceeded(
                        /* internal */ `reverseFaceWinding: face ${f.id} outer-loop ` +
                        'collection', maxSteps);
                    return;
                }
            } while (h !== f.outerLoop);
        }
        const inners: HalfEdge[][] = [];
        for (const innerStart of f.innerLoops) {
            const inner: HalfEdge[] = [];
            let h: HalfEdge = innerStart;
            // Bounded walk (see warnStepCapExceeded).
            let steps = 0;
            do {
                inner.push(h);
                h = h.next!;
                if (++steps > maxSteps) {
                    mesh.warnStepCapExceeded(
                        /* internal */ `reverseFaceWinding: face ${f.id} inner-loop ` +
                        'collection', maxSteps);
                    return;
                }
            } while (h !== innerStart);
            inners.push(inner);
        }
        oldLoops.set(f, { outer, inners });
    }

    // ADR-109 phase 4 — the rings that carry detached wires (a slit
    // on the sheet, a wire hanging off one of its corners, and the
    // vertices with only wires that those reach). Flipping the sheet
    // reverses every ring's cyclic order (it is counter-clockwise
    // about the face's normal); the threaded entries follow from the
    // reversed threading below, but a detached wire's place does not,
    // so these rings are written reversed afterwards and the threading
    // through them read off them. Elsewhere the ring follows the
    // threading as before. A straight wire that leaves the sheet's plane
    // is no part of what turns over: the wires of the ground a standing
    // sheet's corner is on keep their order there, and past it.
    const reversedRings = new Map<Vertex, HalfEdge[]>();
    // ADR-110 D4 — the sheet's own fan at each of its corners (a fin's
    // corner on a box's edge has the box's fan too, which the flip
    // does not touch): read from the sheet's loop half leaving it.
    const sheetFanFrom = new Map<Vertex, HalfEdge>();
    {
        const queue: Vertex[] = [];
        // The sheet's faces at each corner, carried along its wires.
        const facesAt = new Map<Vertex, readonly Face[]>();
        for (const { outer, inners } of oldLoops.values()) {
            for (const loop of [outer, ...inners]) {
                for (const e of loop) {
                    queue.push(e.vertex);
                    if (e.next && !sheetFanFrom.has(e.vertex)) sheetFanFrom.set(e.vertex, e.next);
                }
            }
        }
        const seenV = new Set<Vertex>();
        while (queue.length > 0) {
            const v = queue.pop()!;
            if (seenV.has(v)) continue;
            seenV.add(v);
            const ring = collectVertexRing(v, maxSteps, 'reverseFaceWinding', sheetFanFrom.get(v));
            if (!ring.some(isDetachedWire)) continue;
            // A vertex the wires reach that carries a face of its own
            // (a wire from the sheet to a solid, or to another sheet)
            // keeps its ring: the wire's place there is set by that
            // face, which is not turned over.
            if (ring.some((e) => (e.face !== null && !component.has(e.face))
                || (e.twin !== null && e.twin.face !== null && !component.has(e.twin.face)))) continue;
            const near = facesAt.get(v) ?? [...new Set(ring.flatMap((e) => [e.face, e.twin!.face]).filter((f) => f !== null))];
            const off = new Set(ring.filter((e) => leavesFacePlanes(mesh, e, near)));
            reversedRings.set(v, turnedRing(ring, off));
            for (const e of ring) {
                if (!isDetachedWire(e) || off.has(e)) continue;
                if (!facesAt.has(e.vertex)) facesAt.set(e.vertex, near);
                queue.push(e.vertex);
            }
        }
    }

    // A corner the sheet shares by a point only with faces outside it:
    // the sheet's run of the ring is reversed in place there, after the
    // rewire below (`reverseFreeSheet` checked it is one run).
    const pinchedRings = new Map<Vertex, HalfEdge[]>();
    for (const v of sheetFanFrom.keys()) {
        if (reversedRings.has(v)) continue;
        const ring = collectVertexRing(v, maxSteps, 'reverseFaceWinding', sheetFanFrom.get(v));
        if (!ring.some((e) => touchesFaceOutside(e, component))) continue;
        const split = sheetRunAt(mesh, ring, component);
        if (split) pinchedRings.set(v, [...split.run.slice().reverse(), ...split.rest]);
    }

    // Clear face ownership everywhere in the old loops. Edges whose
    // twins end up in a new loop will be re-claimed; the rest remain
    // boundary (outer-sheet exposure).
    for (const { outer, inners } of oldLoops.values()) {
        for (const e of outer) e.face = null;
        for (const inner of inners) for (const e of inner) e.face = null;
    }

    // Every face in the reversed component gets a
    // fresh outer loop (the twin-flipped, reversed walk). Invalidate
    // each face's simplicity cache before the re-wire below; the
    // next read recomputes.
    for (const f of component) invalidateFaceSimpleCache(mesh, f);

    // Rewire each face's new loops.
    for (const f of component) {
        const { outer, inners } = oldLoops.get(f)!;
        if (outer.length > 0) {
            const newOuter = outer.slice().reverse().map(e => e.twin!);
            for (const e of newOuter) e.face = f;
            for (let i = 0; i < newOuter.length; i++) {
                newOuter[i].next = newOuter[(i + 1) % newOuter.length];
                newOuter[(i + 1) % newOuter.length].prev = newOuter[i];
            }
            f.outerLoop = newOuter[0];
        }
        for (let k = 0; k < inners.length; k++) {
            const inner = inners[k];
            if (inner.length === 0) continue;
            const newInner = inner.slice().reverse().map(e => e.twin!);
            for (const e of newInner) e.face = f;
            for (let i = 0; i < newInner.length; i++) {
                newInner[i].next = newInner[(i + 1) % newInner.length];
                newInner[(i + 1) % newInner.length].prev = newInner[i];
            }
            f.innerLoops.splice(k, 1, newInner[0]);
        }
    }
    // The old loops' half-edges that no new loop claimed are the
    // sheet's boundary now. Their old `.next` can lead into a half-edge
    // another face of the sheet has just claimed (two faces of the
    // sheet meeting at the boundary), so the boundary is threaded
    // again: from a boundary half-edge arriving at `v`, turn about `v`
    // through the faces of the sheet to the boundary half-edge leaving
    // it. Then the ring follows the threading (ADR-109 phase 1).
    const touched: HalfEdge[] = [];
    for (const { outer, inners } of oldLoops.values()) {
        for (const loop of [outer, ...inners]) {
            for (const e of loop) touched.push(e);
        }
    }
    for (const b of touched) {
        if (b.face !== null) continue;
        let out: HalfEdge | null = b.twin;
        for (let steps = 0; out && out.face !== null && steps <= maxSteps; steps++) {
            out = out.prev?.twin ?? null;
        }
        if (out && out.face === null) {
            b.next = out;
            out.prev = b;
        }
    }
    writeRingFromThreading(touched); // ADR-109 phase 1
    // Each ring in its new order: a pinched corner's as built above, a
    // corner wholly inside the sheet's as turned over.
    const rewrites: [Vertex, HalfEdge[], HalfEdge][] = [
        ...[...pinchedRings].map(([v, ring]): [Vertex, HalfEdge[], HalfEdge] => [v, ring, ring[0]]),
        ...[...reversedRings].map(([v, ring]): [Vertex, HalfEdge[], HalfEdge] => [v, ring, ring[0]]),
    ];
    for (const [v, ring, start] of rewrites) {
        const n = ring.length;
        for (let i = 0; i < n; i++) ring[i].rotationNext = ring[(i + 1) % n];
        if (ring.some((e) => !isDetachedWire(e))) threadVertexFromRing(v, maxSteps, 'reverseFaceWinding', start);
    }
    // ADR-110 phase 3 — a sheet edge that is a use of an edge with more
    // than one use (a fin on a box's edge): the flip moved its face to
    // the other half of its use, at the same angle; the ring takes it.
    for (const { outer, inners } of oldLoops.values()) {
        for (const loop of [outer, ...inners]) {
            for (const e of loop) if (edgeStoresRadialRing(e)) requireRadialEdgeOps('reverseFaceWinding').resortEdgeRing(mesh, e);
        }
    }

    // 4. Fix up rail references on rail-bearing surfaces: old
    //    rails are now boundary (or owned by a different face);
    //    their twins are what the reversed face now owns. Covers
    //    both `ruled` and `developable-bezier` (ADR-009) — same
    //    twin-flip pattern.
    for (const f of component) {
        if (hasRails(f.surface)) {
            // A new record (a surface is never written in place, `EdgeCurveCopy.ts`).
            const s = f.surface;
            f.surface = { ...s, railA: s.railA.twin ?? s.railA, railB: s.railB.twin ?? s.railB };
        }
        // ADR-100 amendment — the rulings of an n-sided ruled face
        // flip the same way; the chains swap roles, `u` keeps its ends.
        if (f.surface.kind === 'ruled-chain') {
            const s = f.surface;
            f.surface = { ...s, rulingA: s.rulingA.twin ?? s.rulingA, rulingB: s.rulingB.twin ?? s.rulingB };
        }
    }
}
