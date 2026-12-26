/**
 * Openings a face of the plane takes in (ADR-108 K9 row 2, ADR-080 P8):
 * a line across a tunnel's mouth or an L's notch has the face beside the
 * opening on both sides, in different loops, as `HoleBridge` leaves it.
 * The arrangement sees the opening as void cells; the face's loops are
 * the boundary of the face and its openings together, and each opening
 * reversed.
 * @internal
 */
import type { HalfEdge } from '../half-edge/HalfEdgeMesh';
import { isDetachedWire } from '../half-edge/VertexRing';
import type { ArrangementStructure, DartRec, FragmentRec } from './Arrangement2D';
import type { Pt } from './predicates';
import { segmentArea2, type Curve2D } from './Curve2D';

/**
 * A face of the plane that takes in the openings beside it: its loops,
 * the cycles of the face and the openings together, and one hole along
 * each opening.
 * @internal
 */
export interface AbsorbedFace {
    /** The face's after-cell. */
    cell: string;
    /** The openings' after-cells. */
    voids: string[];
    /** Openings across a line from those, with another face beside them: left as they are. */
    beside: string[];
    /** The face's loops: the boundary of the face and its openings, then each opening reversed. */
    loops: DartRec[][];
}

const keyOf = (frag: number, forward: boolean): string => `${frag}:${forward ? 1 : 0}`;

/**
 * The openings of the plane that a new line divides or closes (a line
 * across a tunnel's mouth, across the notch of an L): void cells bounded
 * by the halves of a face's edges that faces off the plane hold (the
 * walls) and by lines across them, new or already drawn (both halves on
 * the face). The face beside them keeps them as holes, and
 * the line has the face on both sides (ADR-108 K9 row 2, as `HoleBridge`
 * leaves it): the face's loops are the boundary of the face and its
 * openings together, and each opening reversed.
 *
 * An opening that two faces border (a line from the outline to the mouth
 * on either side of it) is left as it is: the opening across the line is
 * taken in, and holds both the line's sides. A line already across, whose
 * two openings a new line leaves to different faces, stays with the
 * largest of them; a new line between two such openings is left as a wire.
 * A loose line (`isLoose`) counts as one across only inside the face: with
 * the plane outside every face beyond it, it closes a sheet beside the face.
 * @internal
 */
export function absorbOpenings(
    after: ArrangementStructure,
    voidAfter: ReadonlySet<string>,
    cycleClass: ReadonlyMap<number, 'face' | 'void'>,
    cellOfCycle: ReadonlyMap<number, string>,
    foreignDart: ReadonlySet<string>,
    lineOrBridge: (frag: number) => boolean,
    isBridge: (frag: number) => boolean,
    isLoose: (frag: number) => boolean,
    frags: ReadonlyMap<number, FragmentRec>,
    shared: ReadonlySet<number>,
): AbsorbedFace[] {
    const cycleOfDart = new Map<string, number>();
    const nextInCycle = new Map<string, DartRec>();
    after.cycles.forEach((cyc, c) => cyc.forEach((d, i) => {
        cycleOfDart.set(keyOf(d.frag, d.forward), c);
        nextInCycle.set(keyOf(d.frag, d.forward), cyc[(i + 1) % cyc.length]);
    }));
    const rev = (d: DartRec): DartRec => ({ frag: d.frag, forward: !d.forward, from: d.to, to: d.from });
    const key = (d: DartRec) => keyOf(d.frag, d.forward);
    const byFace = new Map<string, string[]>();
    const around = new Map<string, ReadonlySet<string>>(); // the faces that border an opening
    for (const rec of after.cells) {
        if (!voidAfter.has(rec.cell.id) || rec.holeCycles.length > 0) continue;
        const cyc = after.cycles[rec.outerCycle];
        if (!cyc.some((d) => !foreignDart.has(key(d)))) continue; // an opening as it was
        const faces = new Set<string>();
        let ok = true;
        for (const d of cyc) {
            if (frags.get(d.frag)?.curve) { ok = false; break; }
            if (foreignDart.has(key(d))) {
                const c = cycleOfDart.get(key(rev(d)));
                if (c === undefined || cycleClass.get(c) !== 'face') { ok = false; break; }
                faces.add(cellOfCycle.get(c)!);
            } else if (!lineOrBridge(d.frag) && cycleOfDart.get(key(rev(d))) !== cycleOfDart.get(key(d))) {
                // (a wire dangling in the opening, with both halves on its cycle, may stay)
                ok = false;
                break;
            }
        }
        if (!ok || faces.size === 0) continue;
        around.set(rec.cell.id, faces);
    }
    // Openings that share a line are taken in together, by one face: the
    // line's halves go to that face's loops, on both sides. A new line
    // with a face on its other side is left as it was.
    const voidOf = (d: DartRec) => {
        const c = cycleOfDart.get(key(d));
        return c === undefined ? undefined : cellOfCycle.get(c);
    };
    const parent = new Map<string, string>();
    const root = (v: string): string => {
        let r = v;
        while (parent.get(r) !== r) r = parent.get(r)!;
        return r;
    };
    const blocked = new Set<string>();
    for (const rec of after.cells) {
        if (!voidAfter.has(rec.cell.id)) continue;
        parent.set(rec.cell.id, rec.cell.id);
    }
    for (const rec of after.cells) {
        if (!around.has(rec.cell.id)) continue;
        for (const d of after.cycles[rec.outerCycle]) {
            if (foreignDart.has(key(d))) continue;
            const other = voidOf(rev(d));
            if (other === undefined) { // the plane outside every face
                // Loose lines past a face's outline close a sheet beside the
                // face, not a part of an opening in it.
                if (isLoose(d.frag)) blocked.add(rec.cell.id);
                continue;
            }
            if (!parent.has(other)) {
                blocked.add(rec.cell.id); // a face on the line's other side
                continue;
            }
            parent.set(root(other), root(rec.cell.id));
        }
    }
    const groups = new Map<string, string[]>();
    for (const v of parent.keys()) groups.set(root(v), [...(groups.get(root(v)) ?? []), v]);
    const areaOf = new Map(after.cells.map((r) => [r.cell.id, r.cell.area]));
    const outerOf = new Map(after.cells.map((r) => [r.cell.id, after.cycles[r.outerCycle]]));
    const besideOf = new Map<string, string[]>();
    for (const group of groups.values()) {
        if (!group.every((v) => around.has(v) && !blocked.has(v))) continue;
        const only = (v: string, f: string) => around.get(v)!.size === 1 && around.get(v)!.has(f);
        // The lines on an opening's edge (one dangling in it has both halves there).
        const across = (v: string) => outerOf.get(v)!.filter((d) => !foreignDart.has(key(d)) && voidOf(rev(d)) !== v);
        const held = (d: DartRec, f: string) => {
            const other = voidOf(rev(d));
            return other !== undefined && only(other, f);
        };
        // The face is the only one round at least one side of every line.
        const able = [...new Set(group.flatMap((v) => [...around.get(v)!]))]
            .filter((f) => group.some((v) => only(v, f)) && group.every((v) => only(v, f) || across(v).every((d) => held(d, f))));
        // One that borders every opening takes them. Failing that, lines
        // already across stay with the largest of the faces.
        let faces = able.filter((f) => group.every((v) => around.get(v)!.has(f)));
        if (faces.length === 0 && group.every((v) => across(v).every((d) => isBridge(d.frag)))) {
            faces = able.sort((a, b) => areaOf.get(b)! - areaOf.get(a)! || (a < b ? -1 : 1)).slice(0, 1);
        }
        if (faces.length !== 1) continue;
        const [face] = faces;
        byFace.set(face, [...(byFace.get(face) ?? []), ...group.filter((v) => only(v, face))]);
        besideOf.set(face, [...(besideOf.get(face) ?? []), ...group.filter((v) => !only(v, face))]);
    }
    const out: AbsorbedFace[] = [];
    for (const [cell, voids] of byFace) {
        const recs = after.cells.filter((r) => r.cell.id === cell || voids.includes(r.cell.id));
        const inUnion = new Set<string>();
        for (const r of recs) for (const c of [r.outerCycle, ...r.holeCycles]) for (const d of after.cycles[c]) inUnion.add(key(d));
        // A wire lying in the face itself (both halves on its own cycles)
        // stays in its loops, as a slit, like any face's.
        const own = new Set<string>();
        for (const r of recs) if (r.cell.id === cell) for (const c of [r.outerCycle, ...r.holeCycles]) for (const d of after.cycles[c]) own.add(key(d));
        const onBoundary = (d: DartRec) => inUnion.has(key(d)) && (!inUnion.has(key(rev(d))) || (own.has(key(d)) && own.has(key(rev(d)))));
        const loops: DartRec[][] = [];
        const seen = new Set<string>();
        for (const r of recs) {
            for (const c of [r.outerCycle, ...r.holeCycles]) {
                for (const d0 of after.cycles[c]) {
                    if (!onBoundary(d0) || seen.has(key(d0))) continue;
                    const loop: DartRec[] = [];
                    let d: DartRec | undefined = d0;
                    while (d && !seen.has(key(d))) {
                        seen.add(key(d));
                        loop.push(d);
                        let n: DartRec | undefined = nextInCycle.get(key(d));
                        let guard = 0;
                        while (n && !onBoundary(n) && guard++ < 64) n = nextInCycle.get(key(rev(n)));
                        d = n && onBoundary(n) ? n : undefined;
                    }
                    if (d === undefined || key(d) !== key(d0)) return [];
                    loops.push(loop);
                }
            }
        }
        // An opening's loop turns the other way round its corners: at a
        // corner the plane's own ring sets (not one it shares with faces
        // off it), every sector there is an opening the face takes in, or
        // the corner joins only two lines.
        const outgoing = new Map<number, DartRec[]>();
        for (const cyc of after.cycles) for (const d of cyc) outgoing.set(d.from, [...(outgoing.get(d.from) ?? []), d]);
        const sectorOf = (d: DartRec) => cellOfCycle.get(cycleOfDart.get(key(d))!);
        let turns = true;
        for (const v of voids) {
            const rec = after.cells.find((r) => r.cell.id === v)!;
            for (const d of after.cycles[rec.outerCycle]) {
                const out = outgoing.get(d.from) ?? [];
                if (shared.has(d.from) || out.length <= 2) continue;
                if (!out.every((x) => voids.includes(sectorOf(x) ?? ''))) turns = false;
            }
        }
        if (!turns) continue;
        for (const v of voids) {
            const rec = after.cells.find((r) => r.cell.id === v)!;
            loops.push(after.cycles[rec.outerCycle].slice().reverse().map(rev));
        }
        out.push({ cell, voids, beside: besideOf.get(cell)!, loops });
    }
    return out;
}

/**
 * New plane members lying in an opening of the plane that faces off the
 * plane close under the vertex (`corners`: the members `[from, to]` that a
 * wall's corner, or a fan of walls, joins, with the opening's sectors
 * between them; a tunnel's mouth, an L's notch): the walls keep their
 * corner, and the members go in the ring beside it, in the sector of the
 * face that takes the opening in (`absorbOpenings`), whose loops along the
 * opening run through them. `order` is the new ring as indices into the
 * old, `moved` the members placed, `covered` the member whose sector is
 * now the walls' corner. `null`: nothing to place.
 * @internal
 */
export function placeAcrossOpenings(
    n: number,
    corners: ReadonlyArray<readonly [number, number]>,
    sectorCell: (k: number) => string | undefined,
    movable: (k: number) => boolean,
    absorbed: readonly AbsorbedFace[],
): { order: number[]; moved: number[]; covered: number[] } | null {
    // The ring's sense against the plane's may run either way (a solid's
    // top, its bottom): the opening lies from either member to the other.
    for (const [from, to] of corners.flatMap(([x, y]) => [[x, y], [y, x]] as const)) {
        if (from < 0 || to < 0 || (from + 1) % n === to) continue;
        const between: number[] = [];
        for (let k = (from + 1) % n; k !== to; k = (k + 1) % n) between.push(k);
        if (!between.every(movable)) continue;
        // The sectors under the walls: the openings a face takes in, and
        // the plane outside every face (past an L's notch).
        const under = [from, ...between].map(sectorCell);
        const taker = absorbed.find((a) => under.some((c) => c !== undefined && a.voids.includes(c))
            && under.every((c) => c === undefined || a.voids.includes(c) || a.beside.includes(c)));
        if (!taker) continue;
        // The openings' loops turn the other way round the corner: the
        // members keep their order in the ring reversed.
        const turned = between.slice().reverse();
        const keep = Array.from({ length: n }, (_, k) => k).filter((k) => !between.includes(k));
        const prev = keep[(keep.indexOf(from) - 1 + keep.length) % keep.length];
        const order: number[] = [];
        if (sectorCell(to) === taker.cell) {
            for (const k of keep) {
                order.push(k);
                if (k === to) order.push(...turned);
            }
        } else if (sectorCell(prev) === taker.cell) {
            for (const k of keep) {
                if (k === from) order.push(...turned);
                order.push(k);
            }
        } else {
            continue;
        }
        return { order, moved: between, covered: [from] };
    }
    return null;
}

/**
 * The plane's ring at a point of a face's edge that a wall holds under it
 * (a point of a tunnel's rim), with new lines leaving it across an
 * opening that a face takes in ({@link placeAcrossOpenings}).
 * @internal
 */
export function coverOpenings(
    order: DartRec[] | null,
    absorbed: readonly AbsorbedFace[],
    after: ArrangementStructure,
    foreignDart: ReadonlySet<string>,
    lineOrBridge: (frag: number) => boolean,
): DartRec[] | null {
    if (!order || absorbed.length === 0 || order.length < 3) return order;
    const cellOfDart = new Map<string, string>();
    for (const rec of after.cells) for (const c of [rec.outerCycle, ...rec.holeCycles]) for (const d of after.cycles[c]) cellOfDart.set(keyOf(d.frag, d.forward), rec.cell.id);
    const n = order.length;
    // Sector k lies between order[k] and order[k + 1]: the cell of the
    // cycle that steps from the reverse of order[k] to order[k + 1].
    const sectorCell = (k: number) => cellOfDart.get(keyOf(order[(k + 1) % n].frag, order[(k + 1) % n].forward));
    const wall = (d: DartRec) => foreignDart.has(keyOf(d.frag, !d.forward)) || foreignDart.has(keyOf(d.frag, d.forward));
    const corners: Array<[number, number]> = [];
    for (let a = 0; a < n; a++) {
        if (!wall(order[a])) continue;
        for (let b = 0; b < n; b++) if (b !== a && wall(order[b])) corners.push([a, b]);
    }
    const perm = placeAcrossOpenings(n, corners, sectorCell, (k) => lineOrBridge(order[k].frag), absorbed);
    return perm ? perm.order.map((k) => order[k]) : order;
}

/**
 * Whether the rings planned where the plane meets faces off it carry the
 * loops of the faces that take openings in: each step of a loop, from
 * `d` into a corner to `dn` out of it, has `dn` next after `d`'s reverse
 * in the corner's ring (detached wires aside). A wire in the face (a
 * line with both halves on one loop, out and back) is threaded at such a
 * corner from the ring: it must lie inside one of the loops' corners.
 * @internal
 */
export function carriesLoops(absorbed: readonly AbsorbedFace[], rings: ReadonlyArray<{ readonly order: ReadonlyArray<DartRec | HalfEdge> }>): boolean {
    // A wire: a line with both halves on one loop (out and back).
    const wireOnly = new Set<number>();
    const corners = new Set<string>();
    const rests: DartRec[][] = [];
    for (const a of absorbed) {
        for (const loop of a.loops) {
            const keys = new Set(loop.map((d) => keyOf(d.frag, d.forward)));
            for (const d of loop) if (keys.has(keyOf(d.frag, !d.forward))) wireOnly.add(d.frag);
        }
    }
    for (const a of absorbed) {
        for (const loop of a.loops) {
            const rest = loop.filter((d) => !wireOnly.has(d.frag));
            if (rest.length === 0) continue;
            rests.push(rest);
            for (let i = 0; i < rest.length; i++) {
                const d = rest[i];
                const dn = rest[(i + 1) % rest.length];
                corners.add(`${keyOf(d.frag, !d.forward)}|${keyOf(dn.frag, dn.forward)}`);
            }
        }
    }
    const ringOf = new Map<string, Array<DartRec | HalfEdge>>();
    for (const r of rings) {
        const all = r.order.filter((y) => 'frag' in y || !isDetachedWire(y));
        const plane = all.filter((y) => !('frag' in y && wireOnly.has(y.frag)));
        for (let i = 0; i < all.length; i++) {
            const y = all[i];
            if (!('frag' in y) || !wireOnly.has(y.frag)) continue;
            const j = plane.indexOf(all.slice(0, i).reverse().find((x) => plane.includes(x)) ?? plane[plane.length - 1]);
            const p = plane[j];
            const q = plane[(j + 1) % plane.length];
            if (!p || !q || !('frag' in p) || !('frag' in q) || !corners.has(`${keyOf(p.frag, p.forward)}|${keyOf(q.frag, q.forward)}`)) return false;
        }
        for (const y of plane) if ('frag' in y) ringOf.set(keyOf(y.frag, y.forward), plane);
    }
    for (const loop of rests) {
        for (let i = 0; i < loop.length; i++) {
            const d = loop[i];
            const dn = loop[(i + 1) % loop.length];
            const plane = ringOf.get(keyOf(dn.frag, dn.forward));
            if (!plane) continue;
            const at = (fr: number, fw: boolean) => plane.findIndex((y) => 'frag' in y && y.frag === fr && y.forward === fw);
            const iIn = at(d.frag, !d.forward);
            if (iIn < 0 || (iIn + 1) % plane.length !== at(dn.frag, dn.forward)) return false;
        }
    }
    return true;
}

/**
 * Thread the loops of the faces that take openings in (each half once),
 * except at the vertices whose ring the plan writes whole (`shared`).
 * @internal
 */
export function threadTakenIn(
    absorbed: readonly AbsorbedFace[] | undefined,
    half: (d: DartRec) => HalfEdge,
    shared: ReadonlySet<number> | undefined,
    link: (he: HalfEdge, next: HalfEdge) => void,
    touched: HalfEdge[],
): void {
    for (const { loops } of absorbed ?? []) {
        for (const cyc of loops) {
            for (let i = 0; i < cyc.length; i++) {
                const dn = cyc[(i + 1) % cyc.length];
                if (shared?.has(dn.from)) continue;
                const he = half(cyc[i]);
                link(he, half(dn));
                touched.push(he);
            }
        }
    }
}

/**
 * The outline and holes of a face that takes openings in: the loop that
 * encloses the most area is the outline; each hole starts where the
 * half-edge points off the outline when it can (the validator reads a
 * hole's root as inside the outline). A curved fragment adds the area
 * between it and its chord: an outline that is mostly an arc encloses
 * almost nothing by its corners alone.
 * @internal
 */
export function takenInLoops(
    taken: AbsorbedFace,
    at: (vid: number) => Pt | null,
    curveOf: (frag: number) => Curve2D | null = () => null,
): { outline: DartRec[]; holes: DartRec[][] } {
    const area = (cyc: readonly DartRec[]) => {
        let a = 0;
        for (const d of cyc) {
            const p = at(d.from)!;
            const q = at(d.to)!;
            a += p.x * q.y - q.x * p.y;
            const c = curveOf(d.frag);
            if (c) a += d.forward ? segmentArea2(c) : -segmentArea2(c);
        }
        return Math.abs(a);
    };
    const sized = taken.loops.map((cyc) => ({ cyc, area: area(cyc) }));
    const outline = sized.reduce((m, l) => (l.area > m.area ? l : m));
    const onOutline = new Set(outline.cyc.map((d) => d.from));
    const holes = sized.filter((l) => l !== outline).map(({ cyc }) => {
        const k = Math.max(0, cyc.findIndex((d) => !onOutline.has(d.to)));
        return [...cyc.slice(k), ...cyc.slice(0, k)];
    });
    return { outline: outline.cyc, holes };
}
