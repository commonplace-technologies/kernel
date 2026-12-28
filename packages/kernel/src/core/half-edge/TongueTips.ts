/**
 * The tip of a tongue, cut off. Where the two faces at a tolerant edge
 * leave the pushed face's sweep at a shallow angle, the sweep's wall cuts
 * them along two curves that near one another toward the edge. On the
 * solid with the edge both stop where they reach its tolerance, at one
 * corner, and the edge goes on from there. On the other solid they run on,
 * a fraction of the tolerance apart, until they meet: a tongue of that wall,
 * whose tip has two sides where the first solid has one edge (ABC 0007
 * 00072291: 9.6e-6 long and 9.8e-7 wide, at an edge of tolerance 1.1e-6).
 *
 * The tip is cut off across the two points that are the one corner there,
 * which become one, and what is left of it is a hair face, folded into the
 * side that has a partner (`HairFaceFold.ts`).
 * @internal
 */
import { LINE_CURVE } from './EdgeCurve';
import { newEntityId } from './EntityId';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { newFace } from './KernelJournal';
import { linkNext, setHalfEdgeFace, setOuterLoop } from './LinkSplice';
import { writeRingFromThreading } from './VertexRing';
import { dropTipFace } from './HairFaceFold';
import { splitEdgeForImprint } from './Imprint';
import { edgeHolds, nearestOnEdge, tubeOf } from './ImprintTubes';
import { sampleHalfEdgeUniform, tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';
import { contractEdge } from './SeamStubContract';
import { setEdgeTolerance, setVertexTolerance } from './ToleranceOps';
import { vertexBand, vertexTolerance } from './TouchBand';
import { TRIM_EDGE_SAG_REL } from '../math/tolerances/halfEdge';
import { railPairScale } from '../math/RailPairEval';

/** Surfaces that are the same on either side of a cut: they do not hold the face's own edges. */
const KEPT_KINDS: ReadonlySet<string> = new Set(['planar', 'trimmed-patch', 'trimmed-rail']);

const lengthOf = (h: HalfEdge): number => h.vertex.position.distanceTo(h.twin!.vertex.position);

/**
 * {@link cutTongueTips} and {@link foldStripsBeside} on both operands: what
 * is left without a partner in `lonelyA`, `lonelyB` where `partners` pair the
 * rest. Returns how many tips and stretches went.
 * @internal
 */
export function cutTongues(
    a: HalfEdgeMesh, lonelyA: readonly HalfEdge[], b: HalfEdgeMesh, lonelyB: readonly HalfEdge[], partners: ReadonlyArray<{ a: HalfEdge; b: HalfEdge }>, tol: number,
): number {
    const ofA = partners.map((p) => p.a), ofB = partners.map((p) => p.b);
    return [cutTongueTips, foldStripsBeside].reduce((n, cut) => n + cut(a, lonelyA, ofA, ofB, tol) + cut(b, lonelyB, ofB, ofA, tol), 0);
}

/** The corners `seams` end at that carry a tolerance: where all is exact, a tip is a real one, and two solids that graze each other are paired by other steps (fuzz hunt 4293349a53). */
function tolerantEnds(seams: readonly HalfEdge[]): Vertex[] {
    return [...new Set(seams.flatMap((h) => (h.twin ? [h.vertex, h.twin.vertex] : [h.vertex])))].filter((v) => vertexBand(v) > 0);
}

/**
 * How far an edge may stand off `face`: a wall a push builds holds its edges
 * to its own size, not to a tolerance they carry (`checkTrimmedRailFaces`), so
 * a tip or strip wider than that, between two faces, stays (ABC 00065233: 9.2e-6, the wall's 3.6e-6).
 */
function edgeSag(face: Face | null): number {
    return face?.surface.kind === 'trimmed-rail' ? TRIM_EDGE_SAG_REL * railPairScale(face.surface.rails) : Infinity;
}

/** How far the edge `side` stands from `h` between its ends, whose corners hold what they miss by. */
function standsBy(mesh: HalfEdgeMesh, side: HalfEdge, h: HalfEdge): number {
    return tessellateHalfEdge(side, deviationOf(side), mesh).slice(1, -1).reduce((d, p) => Math.max(d, nearestOnEdge(mesh, h, p)?.distanceTo(p) ?? 0), 0);
}

/**
 * Cut off the tip each of `lonely` (seams of `mesh` without a partner) is
 * a side of, where the tip's other side is one of `paired` and both start
 * within the band of one end of `others`, the other operand's partnered
 * seams. Returns how many went.
 * @internal
 */
export function cutTongueTips(
    mesh: HalfEdgeMesh, lonely: readonly HalfEdge[], paired: readonly HalfEdge[], others: readonly HalfEdge[], tol: number,
): number {
    if (lonely.length === 0) return 0;
    const partnered = new Set<HalfEdge>(paired.flatMap((h) => (h.twin ? [h, h.twin] : [h])));
    const corners = tolerantEnds(others);
    const lone = new Set<HalfEdge>(lonely);
    let n = 0;
    for (const l of lonely) {
        for (const h of [l, l.twin]) {
            if (!h?.face || !h.twin || mesh.halfEdges.get(h.id) !== h || !KEPT_KINDS.has(h.face.surface.kind)) continue;
            // The tip's point is at either end of `h`; its other side starts there.
            const tip = [h.prev, h.next].flatMap((side) => {
                if (!side?.twin || !partnered.has(side)) return [];
                const [drop, keep] = side === h.prev ? [h.vertex, side.twin.vertex] : [h.twin!.vertex, side.vertex];
                const width = keep.position.distanceTo(drop.position);
                const at = drop === keep ? undefined : corners.find((v) => [keep, drop].every((x) => x.position.distanceTo(v.position) <= tol + vertexBand(v)));
                // No tip where it is no longer than it is wide.
                return at && lengthOf(h) > width && (side.twin.face === h.twin!.face || standsBy(mesh, side, h) <= edgeSag(h.twin!.face)) ? [{ keep, drop, at }] : [];
            })[0];
            if (!tip) continue;
            const face = h.face, surface = face.surface, chord = mesh.splitFace(face, tip.keep, tip.drop);
            const rest = [chord, chord.twin!].find((x) => x.face !== h.face)?.face;
            for (const f of [rest, h.face]) if (f) f.surface = surface;
            // Where one face lies on both sides of the tip, it takes the tip in; the chord then goes either way.
            for (const x of rest ? [chord, chord.twin!] : []) if (mesh.getFaceHalfEdges(x.face!).length === 3 && dropTipFace(mesh, x)) break;
            if (rest && contractEdge(mesh, chord, tip.keep, tip.drop, 2 * (tol + vertexBand(tip.at)), lone)) n++;
            break;
        }
    }
    return n;
}

/** Points of a strip's paired side read against its lonely one. */
const STRIP_SAMPLES = 5;

/**
 * Fold a stretch of a strip into one side: a face of `mesh` no wider than the
 * band of the corners the other solid has at both ends of the stretch, where
 * the cut runs along one of its sides, already partnered (one of `paired` or
 * several, end to end), and the other side is left over in `lonely` (ABC 0007
 * 00072399: a face of the part 1.2e-6 wide, one edge of the sweep for both
 * sides). It is cut across at the ends of the stretch and at each corner
 * between, and each cut contracted onto the partnered side. `others` are the
 * other operand's partnered seams. Returns how many stretches went.
 * @internal
 */
export function foldStripsBeside(
    mesh: HalfEdgeMesh, lonely: readonly HalfEdge[], paired: readonly HalfEdge[], others: readonly HalfEdge[], tol: number,
): number {
    if (lonely.length === 0) return 0;
    const partnered = new Set<HalfEdge>(paired.flatMap((h) => (h.twin ? [h, h.twin] : [h])));
    const corners = tolerantEnds(others);
    /** The band of a corner both points are at, or -1. */
    const bandAt = (u: Vertex, v: Vertex): number => corners.reduce((b, c) => {
        const band = tol + vertexBand(c);
        return u.position.distanceTo(c.position) <= band && v.position.distanceTo(c.position) <= band ? Math.max(b, band) : b;
    }, -1);
    let n = 0;
    for (const h of lonely.flatMap((l) => (l.twin ? [l, l.twin] : []))) {
        if (!h.face || mesh.halfEdges.get(h.id) !== h || !KEPT_KINDS.has(h.face.surface.kind)) continue;
        const side = pairedSide(mesh, h, partnered, bandAt);
        if (side && foldStretch(mesh, h, side.chain, side.band, new Set(lonely))) n++;
    }
    return n;
}

/** The run of partnered edges across `h`'s face from its end back to its start, both ends at a corner `bandAt` knows, all of it within that band of `h`. */
function pairedSide(
    mesh: HalfEdgeMesh, h: HalfEdge, partnered: ReadonlySet<HalfEdge>, bandAt: (u: Vertex, v: Vertex) => number,
): { chain: HalfEdge[]; band: number } | null {
    const loop = mesh.getFaceHalfEdges(h.face!);
    const from = loop.indexOf(h), rest = [...loop.slice(from + 1), ...loop.slice(0, from)];
    for (let i = 0; i < rest.length; i++) {
        const first = bandAt(rest[i].twin!.vertex, h.vertex);
        for (let j = i; first > 0 && j < rest.length && partnered.has(rest[j]); j++) {
            const last = bandAt(rest[j].vertex, h.twin!.vertex), band = Math.max(first, last);
            if (last < 0) continue;
            const chain = rest.slice(i, j + 1);
            // No stretch where it is no longer than it is wide.
            if (lengthOf(h) > 2 * band && chain.every((c) => sampleHalfEdgeUniform(c, STRIP_SAMPLES, mesh).every((p) => edgeHolds(mesh, h, p, 2 * band)))) return { chain, band };
        }
    }
    return null;
}

/** Cut the face between `h` and `chain` across at every corner of the chain, and contract the cuts onto it. */
function foldStretch(mesh: HalfEdgeMesh, h: HalfEdge, chain: readonly HalfEdge[], band: number, lone: Set<HalfEdge>): boolean {
    // How far the kept side is from the one folded onto it: from now on it borders that one's face too.
    const apart = chain.reduce((d, c) => sampleHalfEdgeUniform(c, STRIP_SAMPLES, mesh).reduce((e, p) => Math.max(e, nearestOnEdge(mesh, h, p)?.distanceTo(p) ?? band), d), 0);
    if (apart > edgeSag(h.twin!.face)) return false;
    const hold = (): void => {
        for (const c of chain) setEdgeTolerance(c, Math.max(tubeOf(c), apart));
        for (const v of new Set(chain.flatMap((c) => [c.vertex, c.twin!.vertex]))) setVertexTolerance(v, Math.max(vertexTolerance(v), apart));
    };
    const stations: Array<{ keep: Vertex; drop: Vertex }> = [{ keep: chain[0].twin!.vertex, drop: h.vertex }];
    let left = h;
    for (const c of chain.slice(0, -1)) {
        const p = nearestOnEdge(mesh, left, c.vertex.position);
        if (!p) return false;
        const at = splitEdgeForImprint(mesh, left, p), loop = mesh.getFaceHalfEdges(c.face!);
        stations.push({ keep: c.vertex, drop: at });
        // The part still to be cut runs into the new corner; both parts stay without a partner.
        const [into, out] = [loop.find((x) => x.vertex === at), loop.find((x) => x.twin!.vertex === at)];
        if (!into || !out) return false;
        for (const x of [into, out]) { lone.add(x); lone.add(x.twin!); }
        left = into;
    }
    stations.push({ keep: chain[chain.length - 1].vertex, drop: left.twin!.vertex });
    let ok = false;
    for (const { keep, drop } of stations) {
        if (keep === drop) continue;
        const face = [...chain].reverse().map((c) => c.face!).find((f) => { const at = mesh.getFaceVertices(f); return at.includes(keep) && at.includes(drop); });
        if (!face) return ok;
        const chord = cutAcross(mesh, face, keep, drop);
        if (!chord || !contractEdge(mesh, chord, keep, drop, 2 * band, lone)) return ok;
        ok = true;
        hold();
    }
    return ok;
}

/**
 * Cut `face`, one loop, in two by a line from `a` to `b`, two of its corners.
 * Its loop is parted there as it stands: read by `splitFace`, a chord across a
 * strip is off a curved face by as much as the strip is wide, so not in it, and
 * a part that long and narrow has no area. `null` where the loop passes either
 * corner more than once, or a wire is in it there.
 * @internal
 */
export function cutAcross(mesh: HalfEdgeMesh, face: Face, a: Vertex, b: Vertex): HalfEdge | null {
    const loop = mesh.getFaceHalfEdges(face);
    const into = (v: Vertex): HalfEdge | null => {
        const at = loop.filter((h) => h.vertex === v);
        return at.length === 1 && at[0].twin?.rotationNext === at[0].next ? at[0] : null;
    };
    const [toA, toB] = [into(a), into(b)];
    if (face.innerLoops.length > 0 || !toA?.next || !toB?.next || toA === toB) return null;
    const [fromA, fromB] = [toA.next, toB.next];
    const { h1: ab, h2: ba } = mesh.createHalfEdgePair(a, b, LINE_CURVE);
    linkNext(toA, ab); linkNext(ab, fromB);
    linkNext(toB, ba); linkNext(ba, fromA);
    const other = newFace({ id: newEntityId(), outerLoop: ab, innerLoops: [], surface: face.surface, ...(face.tags ? { tags: face.tags } : {}), ...(face.hidden ? { hidden: true as const } : {}) });
    mesh.faces.set(other.id, other);
    setOuterLoop(face, ba);
    setHalfEdgeFace([ba], face);
    setHalfEdgeFace(mesh.getFaceHalfEdges(other), other);
    writeRingFromThreading([toA, ab, toB, ba]);
    for (const f of [face, other]) { f.isSimpleCache = null; mesh.reindexFace(f); }
    return ab;
}
