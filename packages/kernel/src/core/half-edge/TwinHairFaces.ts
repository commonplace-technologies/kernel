/**
 * Hair faces both operands have. A face of one solid crosses the two faces
 * at a tolerant edge of the other along two curves, one on each, and both
 * lie within the edge's tolerance: one is read as the edge and the other,
 * a fraction of the tolerance beside it, as a cut of its own. Every seam
 * finds its partner, and each operand is left with a hair face between the
 * two, whose sides cross one another as often as not (ABC 00066680: five
 * such faces along edges of tolerance 2.7e-7).
 *
 * Where every side of a hair face is partnered with a side of one hair
 * face of the other operand, both are folded away the same way
 * (`HairFaceFold.ts`): the seam is the edge.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { projectToRailPair } from '../math/RailPairEval';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { canFold, foldTwoSided, hairSides, keptSide } from './HairFaceFold';
import { nearestOnEdge, offFaceOf, tubeOf } from './ImprintTubes';
import { contractEdge } from './SeamStubContract';

/** A hair face by its sides: the one to keep, the one to drop, and the short side between them, if any. */
interface Hair { keep: HalfEdge; drop: HalfEdge; short: HalfEdge | null }

/** The face of `h` by its sides, when it has two, or two and one no longer than `2 * band`. */
function sidesAt(mesh: HalfEdgeMesh, h: HalfEdge, band: number): Hair | null {
    const p = h.next, q = p?.next;
    if (!h.face || !p || !q || p === h) return null;
    if (q === h) return canFold(h, p) ? asHair(keptSide([h, p]), null) : null;
    if (q.next !== h) return null;
    const size = (x: HalfEdge): number => x.vertex.position.distanceTo(x.twin!.vertex.position);
    const short = [h, p, q].reduce((s, x) => (size(x) < size(s) ? x : s));
    const sides = size(short) <= 2 * band ? hairSides(mesh, short, 2 * band) : null;
    return sides && asHair(keptSide(sides), short);
}

const asHair = ([keep, drop]: [HalfEdge, HalfEdge], short: HalfEdge | null): Hair => ({ keep, drop, short });

/** Points read along the side to drop, and between each and the side to keep. */
const SIDE_SAMPLES = 9, STRIP_SAMPLES = 4;

/** {@link offFaceOf}, and off what a cut left of a wall between two rails. */
function offSurface(mesh: HalfEdgeMesh, f: Face): ((p: Vector3) => number | null) | null {
    const s = f.surface;
    return s.kind === 'trimmed-rail' ? (p) => projectToRailPair(s.rails, p).dist : offFaceOf(mesh, f);
}

/**
 * Whether the two hair faces are one strip of surface at the edge's
 * tolerance `band`: every point between the sides lies on both faces. The
 * strip's width does not tell: two surfaces that part at a shallow angle
 * are within a tolerance of each other for many (`ImprintRimSlivers.ts`).
 * But where both faces are flat and in one plane to the weld `tol`, a strip
 * wider than the bands of both its sides is a piece both solids have (ABC
 * 00063715: a disc's rim cut in beside a letter's outline).
 */
function areOneStrip(a: HalfEdgeMesh, f: Hair, b: HalfEdgeMesh, g: Hair, band: number, tol: number): boolean {
    const offA = offSurface(a, f.drop.face!), offB = offSurface(b, g.drop.face!);
    const flat = f.drop.face!.surface.kind === 'planar' && g.drop.face!.surface.kind === 'planar';
    let width = 0, apart = 0;
    return !!offA && !!offB && sampleHalfEdgeUniform(f.drop, SIDE_SAMPLES, a).every((p) => {
        const foot = nearestOnEdge(a, f.keep, p);
        if (!foot) return false;
        width = Math.max(width, foot.distanceTo(p));
        for (let k = 0; k <= STRIP_SAMPLES; k++) {
            const q = foot.clone().lerp(p, k / STRIP_SAMPLES);
            const off = Math.max(offA(q) ?? Infinity, offB(q) ?? Infinity);
            if (off > band) return false;
            apart = Math.max(apart, off);
        }
        return true;
    }) && (!flat || width <= 2 * band || apart > tol);
}

/** Fold `f` away in its mesh, its short side to the end the kept side has. */
function fold(mesh: HalfEdgeMesh, f: Hair, cap: number): boolean {
    if (!f.short) { foldTwoSided(mesh, f.keep, f.drop); return true; }
    const ends = [f.short.vertex, f.short.twin!.vertex];
    const at = ends.find((v) => v === f.keep.vertex || v === f.keep.twin!.vertex);
    return !!at && contractEdge(mesh, f.short, at, at === ends[0] ? ends[1] : ends[0], cap, new Set([f.drop]));
}

/**
 * Fold away each hair face of `a` whose sides are partnered with the sides
 * of one hair face of `b`, in both. Returns how many; the caller pairs the
 * seams again.
 * @internal
 */
export function foldTwinHairs(a: HalfEdgeMesh, b: HalfEdgeMesh, partners: ReadonlyArray<{ a: HalfEdge; b: HalfEdge }>, tol: number): number {
    const inB = new Map<HalfEdge, HalfEdge>();
    for (const p of partners) { inB.set(p.a, p.b); if (p.a.twin) inB.set(p.a.twin, p.b); }
    let n = 0;
    for (const p of partners) {
        for (const h of [p.a, p.a.twin]) {
            if (!h || a.halfEdges.get(h.id) !== h) continue;
            // The tolerance the edge is known to, whichever operand holds it.
            const band = tol + Math.max(tubeOf(p.a), tubeOf(p.b));
            const f = band > tol ? sidesAt(a, h, band) : null;
            const [k, d] = f ? [inB.get(f.keep), inB.get(f.drop)] : [];
            const s = f?.short ? inB.get(f.short) : null;
            if (!f || !k || !d || s === undefined || b.halfEdges.get(k.id) !== k || b.halfEdges.get(d.id) !== d) continue;
            // The face of B between the two partners.
            const face = [k.face, k.twin?.face].find((x) => !!x && (d.face === x || d.twin?.face === x));
            const on = (x: HalfEdge): HalfEdge => (x.face === face ? x : x.twin!);
            const g = face ? sidesAt(b, on(k), band) : null;
            if (!g || !!g.short !== !!s || (s && g.short !== on(s))) continue;
            const other: Hair = { keep: on(k), drop: on(d), short: g.short };
            if (!areOneStrip(a, f, b, other, band, tol)) continue;
            if (fold(a, f, 2 * band) && fold(b, other, 2 * band)) n++;
        }
    }
    return n;
}
