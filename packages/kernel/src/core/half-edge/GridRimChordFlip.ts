/**
 * A grid-kind face's cell triangles with no chord between two samples of
 * its rim with one face: the Boolean's fill (`pushGridPatchFace`, through
 * host code) and the render / compose emitter
 * (`TrimmedPatch.ts` `session`).
 *
 * Earcut, given a cell whose ring runs along a rim a hair from straight
 * in `(u, v)`, clips ears of three rim samples: slivers between the rim
 * and a chord across two or more of its samples. In `(u, v)` each sliver
 * is inside the region. In space it lies along the edge, and whether it
 * is inside the face depends on which way the edge bends there, which a
 * rim straight to a few parts in 10⁴ in `(u, v)` does not say: a face
 * whose edge follows the surface round a bend sees it straight, the face
 * across sees it curve. That face clips the same chord, legitimately;
 * the chord is used four times, and the soup is not a two-manifold (NIST
 * CTC 02 AP242-e2: 18 chords in its bottom B-spline faces, the host's own
 * tessellation open; ABC 00068511 at the default render deviation: two
 * B-spline faces fanned one rim's samples from its corner, the conversion's
 * soup carried the chord twice each way).
 *
 * {@link flipRimChords} exchanges each such chord for the other diagonal
 * of the two triangles on it, from the apex on the rim to the far apex
 * off it, when that quadrilateral is convex and both new triangles stay
 * in one cell. A flip removes one rim chord and adds none, so the pass
 * ends; it fans the rim's samples from a point off the rim. A chord no
 * flip can remove stays.
 *
 * The rim is the face across, not the edge: two edges meeting at a
 * vertex along one neighbor are one rim (the neighbor may chord across
 * the vertex).
 * @internal
 */
import type { UvPoint } from '../math/RuledStripTrim';

type Tri = [UvPoint, UvPoint, UvPoint];

const keyOf = (p: UvPoint): string => `${p[0]}|${p[1]}`;
const area2 = (a: UvPoint, b: UvPoint, c: UvPoint): number =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/** Whether `xs` lie between two consecutive of the sorted `lines`. */
function oneCell(xs: readonly number[], lines: readonly number[]): boolean {
    const lo = Math.min(...xs), hi = Math.max(...xs);
    for (let i = 0; i + 1 < lines.length; i++) if (lo >= lines[i] && hi <= lines[i + 1]) return true;
    return false;
}

/**
 * `tris` with every chord between two points of one rim flipped away
 * where it can be (module doc). `rimsOf(p)` names the rims `p` is a
 * sample of (two at a corner between rims; none inside the face).
 * Triangles keep their winding; the list is a new one. `accept`, when
 * given, may refuse a flip (the two triangles it would replace, and the
 * two it would make).
 * @internal
 */
export function flipRimChords(
    tris: readonly Tri[],
    rimsOf: (p: UvPoint) => readonly unknown[] | undefined,
    uGrid: readonly number[],
    vGrid: readonly number[],
    accept?: (was: readonly [Tri, Tri], next: readonly [Tri, Tri]) => boolean,
): Tri[] {
    const out: Tri[] = tris.map((t) => [t[0], t[1], t[2]]);
    // `rimsOf` builds string keys per call, and the pass asks it for the
    // same points again and again (every side of every triangle, on every
    // sweep): read each point once, by the point object.
    const seen = new Map<UvPoint, readonly unknown[] | undefined>();
    const rimsAt = (p: UvPoint): readonly unknown[] | undefined => {
        if (seen.has(p)) return seen.get(p);
        const r = rimsOf(p);
        seen.set(p, r);
        return r;
    };
    const oneRim = (p: UvPoint, q: UvPoint): boolean => {
        const a = rimsAt(p), b = rimsAt(q);
        return !!a && !!b && a.some((e) => b.includes(e));
    };
    if (!out.some(([a, b, c]) => oneRim(a, b) && oneRim(b, c) && oneRim(c, a))) return out;
    // Each point's number, by value (`keyOf`): equal points are one point
    // whichever object holds them; read once per object, as `rimsAt` is.
    const byKey = new Map<string, number>(), byObject = new Map<UvPoint, number>();
    const idOf = (p: UvPoint): number => {
        let id = byObject.get(p);
        if (id === undefined) {
            const k = keyOf(p);
            id = byKey.get(k);
            if (id === undefined) { id = byKey.size; byKey.set(k, id); }
            byObject.set(p, id);
        }
        return id;
    };
    // Directed side `p→q` → the triangle holding it, keyed by the two
    // points' numbers (exact below 2⁵³: fewer than 2²⁶ points).
    const side = new Map<number, number>();
    const sideKey = (p: UvPoint, q: UvPoint) => idOf(p) * 67108864 + idOf(q);
    const index = (t: number, on: boolean) => {
        for (let k = 0; k < 3; k++) {
            const s = sideKey(out[t][k], out[t][(k + 1) % 3]);
            if (on) side.set(s, t); else side.delete(s);
        }
    };
    out.forEach((_, t) => index(t, true));
    const sign = Math.sign(out.reduce((s, [a, b, c]) => s + area2(a, b, c), 0));
    // Only a triangle with a side between two samples of one rim can
    // flip; the sweeps visit those (in the same order, so the same flips).
    const hasRimSide = (t: number) => out[t].some((p, k) => oneRim(p, out[t][(k + 1) % 3]));
    const live = out.map((_, t) => hasRimSide(t));
    let flipped = true;
    while (flipped) {
        flipped = false;
        for (let t = 0; t < out.length; t++) {
            if (!live[t]) continue;
            for (let k = 0; k < 3; k++) {
                const p = out[t][k], q = out[t][(k + 1) % 3], a = out[t][(k + 2) % 3];
                if (!oneRim(p, q)) continue;
                const u = side.get(sideKey(q, p));
                if (u === undefined) continue; // the rim itself, not a chord
                const ip = idOf(p), iq = idOf(q);
                const b = out[u].find((x) => idOf(x) !== ip && idOf(x) !== iq);
                if (!b || oneRim(a, b)) continue;
                // (p, q, a) and (q, p, b) → (p, b, a) and (q, a, b).
                const n1: Tri = [p, b, a], n2: Tri = [q, a, b];
                if (!(sign * area2(...n1) > 0 && sign * area2(...n2) > 0)) continue;
                if (![n1, n2].every((n) => oneCell(n.map((x) => x[0]), uGrid) && oneCell(n.map((x) => x[1]), vGrid))) continue;
                if (accept && !accept([out[t], out[u]], [n1, n2])) continue;
                index(t, false); index(u, false);
                out[t] = n1; out[u] = n2;
                index(t, true); index(u, true);
                live[t] = hasRimSide(t); live[u] = hasRimSide(u);
                flipped = true;
                break;
            }
        }
    }
    return out;
}
