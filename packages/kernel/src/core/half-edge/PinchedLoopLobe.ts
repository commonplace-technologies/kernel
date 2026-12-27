/**
 * Rule 8g, its pinched reading: the outer loop of a flat face that visits
 * a corner twice (an island joined to the outline at one corner) keeps
 * each part it encloses the other way round inside the outline it hangs
 * from.
 *
 * Such a loop is two rings joined at the corner: the outline, and the
 * island wound against it, a hole of the outline. Where a corner of the
 * island lies past the outline, the island's walk leaves the face and comes
 * back: a lobe wound against the face, with no crossing for the
 * pairwise test to read when the lobe's ends pass the band of an outline
 * corner (fuzz hunt bucket d288001ffe: a round wall's piece carved by a
 * rigid shift, then grown concentric from its shifted center, ended
 * 1.4e-6 outside the wall; the top face's island ran out past the wall's
 * corners and back, and its triangles covered 9.1e-3 of a face of 5.8e-3).
 * A lobe within the band is a sliver the degenerate-face rules read.
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { SurfaceTrimUnresolved } from './EdgeCurve';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';
import { newellNormal } from './ShortCurvedLoop';
import { hypot2 } from '../math/hypot';

/** How much finer than the band an outline is drawn to read an island against it. */
const FINE_PER_PAD = 16;

/** The points `e` is drawn with (at sag `sag`, else as it renders), from its start to its end (`null`: not drawable). */
function drawn(mesh: HalfEdgeMesh, e: HalfEdge, sag?: number): Vector3[] | null {
    if (!e.curve || e.curve.type === 'line') return [e.twin!.vertex.position, e.vertex.position];
    try {
        const pts = tessellateHalfEdge(e, sag ?? deviationOf(e), mesh);
        return pts.length >= 2 ? pts : null;
    } catch (err) {
        if (err instanceof SurfaceTrimUnresolved) return null;
        throw err;
    }
}

/** The rings a loop that visits a corner more than once is made of, each closed at the corner it returns to. */
function ringsOf(loop: readonly HalfEdge[]): HalfEdge[][] {
    const rings: HalfEdge[][] = [];
    const stack: HalfEdge[] = [];
    for (const e of loop) {
        stack.push(e);
        const end = e.vertex;
        // The ring closes where the walk comes back to a corner it left from earlier on the stack.
        for (let k = stack.length - 1; k >= 0; k--) {
            if (stack[k].twin!.vertex !== end) continue;
            if (k > 0 || stack.length < loop.length) rings.push(stack.splice(k));
            break;
        }
    }
    if (stack.length > 0) rings.push(stack);
    return rings;
}

/** Twice the signed area of `ring` in the plane (`u`, `w`). */
function area2(ring: readonly { x: number; y: number }[]): number {
    let a = 0;
    for (let k = 0; k < ring.length; k++) {
        const p = ring[k], q = ring[(k + 1) % ring.length];
        a += p.x * q.y - q.x * p.y;
    }
    return a;
}

/** Whether `p` lies inside `ring` (even-odd) or within `pad` of its boundary. */
function insideOrOn(p: { x: number; y: number }, ring: readonly { x: number; y: number }[], pad: number): boolean {
    let inside = false;
    for (let k = 0, j = ring.length - 1; k < ring.length; j = k++) {
        const a = ring[k], b = ring[j];
        if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
        const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
        if (hypot2(a.x + t * dx - p.x, a.y + t * dy - p.y) <= pad) return true;
    }
    return inside;
}

/**
 * A corner of an island of the pinched outer `loop` of a flat face lying
 * more than `pad` outside every ring of the loop wound the face's way, or
 * `null` (the loop visits no corner twice, cannot be drawn, or keeps every
 * island inside).
 * @internal
 */
export function pinchedLoopLobe(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], pad: number): Vector3 | null {
    if (loop.length < 4 || loop.some((e) => !e.twin)) return null;
    const corners = new Set(loop.map((e) => e.vertex));
    if (corners.size === loop.length) return null;
    // Each ring as it renders, and finely (chords sagging at most `sag`): an outline's render chords
    // sag inside its curves, so an island tangent to a curved outline would read as past it.
    const sag = pad / FINE_PER_PAD;
    const rings: Vector3[][] = [];
    const fine: Vector3[][] = [];
    for (const ring of ringsOf(loop)) {
        const pts: Vector3[] = [];
        const close: Vector3[] = [];
        for (const e of ring) {
            const d = drawn(mesh, e);
            const f = drawn(mesh, e, sag);
            if (!d || !f) return null;
            pts.push(...d.slice(0, -1));
            close.push(...f.slice(0, -1));
        }
        if (pts.length < 3) continue;
        rings.push(pts);
        fine.push(close);
    }
    if (rings.length < 2) return null;
    const normal = newellNormal(rings.flat());
    if (!(normal.lengthSq() > 0)) return null;
    normal.normalize();
    const u = Math.abs(normal.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    u.sub(normal.clone().multiplyScalar(u.dot(normal))).normalize();
    const w = normal.clone().cross(u);
    const plane = (r: Vector3[]) => r.map((p) => ({ x: p.dot(u), y: p.dot(w) }));
    const flat = rings.map(plane);
    const areas = flat.map(area2);
    const way = Math.sign(areas.reduce((s, a) => s + a, 0));
    // The island's points lie on its curves; the outline's fine chords within `sag` of its own.
    const outlines = fine.filter((_, i) => Math.sign(areas[i]) === way).map(plane);
    for (let i = 0; i < flat.length; i++) {
        if (Math.sign(areas[i]) === way) continue;
        for (let k = 0; k < flat[i].length; k++) {
            if (!outlines.some((o) => insideOrOn(flat[i][k], o, pad + sag))) return rings[i][k];
        }
    }
    return null;
}
