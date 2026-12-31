/**
 * A circle or ellipse of a STEP edge taken through the edge's vertices
 * when they lie a hair off it (`stepBrep.ts`): so the kernel's arc ends
 * at its vertices to its own resolution, however finely the file states
 * its uncertainty. Each vertex's distance from the conic is reported
 * first, for the reader to measure against its tolerance cap.
 */
import type { Vec3 } from '../ImportIR';
import { vec, type Frame } from './stepGeometry';
import { TOLERANCE_CAP_REL } from '../../../math/tolerances/halfEdge';
import { WELD_REL } from '../../../math/ScaleRelativeTolerance';
import { hypot2, hypot3 } from '../../../math/hypot';
import { maxOf } from '../../../lists';

/**
 * The conic (`frame`, semi-axes `ra`, `rb`; a circle when `type` is
 * `CIRCLE`) refitted through `pa` and `pb` (one vertex when `whole`),
 * each vertex's distance from the file's conic passed to `off` first.
 * @internal
 */
export function conicThroughVertices(
    type: 'CIRCLE' | 'ELLIPSE', frame: Frame, ra: number, rb: number, pa: Vec3, pb: Vec3, whole: boolean, off: (d: number) => void,
): { f: Frame; ra: number; rb: number } {
    let f = frame;
    const local = (p: Vec3): [number, number, number] => { const d = vec.sub(p, f.o); return [vec.dot(d, f.x), vec.dot(d, f.y), vec.dot(d, f.z)]; };
    if (type === 'CIRCLE' && whole) {
        // A whole circle through its one vertex: its radius and its plane taken through the vertex.
        const [x, y, h] = local(pa), r = hypot2(x, y);
        off(hypot2(h, r - ra));
        return { f: { ...f, o: vec.add(f.o, vec.mul(f.z, h)) }, ra: r, rb: r };
    }
    if (type === 'CIRCLE') {
        // An arc whose vertices are further off it than the kernel's arcs may end from theirs: its center
        // moved in its plane onto the line its two vertices are equally far from (the nearest point of it),
        // its plane through their middle height; the radius theirs. Closer, the file's own circle is kept:
        // it may be a circle another face is built on (a torus's crest, where a plane touches it), which a
        // refit would part from that face by as much as it moves.
        const [xa, ya, ha] = local(pa), [xb, yb, hb] = local(pb);
        const offs = [[xa, ya, ha], [xb, yb, hb]].map(([x, y, h]) => hypot2(h, hypot2(x, y) - ra));
        for (const d of offs) off(d);
        const mx = (xa + xb) / 2, my = (ya + yb) / 2, dx = xb - xa, dy = yb - ya, dd = dx * dx + dy * dy;
        // Half the band the validator gives an arc's two ends together (its box the circle's cube).
        const band = WELD_REL * hypot3(2 * ra, 2 * ra, 2 * ra);
        if (!(dd > 0 && offs[0] + offs[1] > band)) return { f, ra, rb: ra };
        // The center c = m + s·(−dy, dx) nearest the old center (the origin here).
        const sc = -(mx * -dy + my * dx) / dd, cx = mx - sc * dy, cy = my + sc * dx;
        const o = vec.add(f.o, vec.add(vec.add(vec.mul(f.x, cx), vec.mul(f.y, cy)), vec.mul(f.z, (ha + hb) / 2)));
        // Two vertices at different heights: the plane turned about the line square to their chord through
        // the center, so it holds both (a turn of the height difference over the chord), and the center
        // kept equally far from them.
        const chord = vec.unit(vec.sub(pb, pa));
        const z = vec.unit(vec.sub(f.z, vec.mul(chord, vec.dot(f.z, chord))));
        const x = vec.unit(vec.sub(f.x, vec.mul(z, vec.dot(f.x, z))));
        const mid = vec.mul(vec.add(pa, pb), 0.5);
        const center = vec.sub(o, vec.mul(z, vec.dot(vec.sub(o, mid), z)));
        f = { o: center, x, y: vec.cross(z, x), z };
        const r = Math.hypot(...vec.sub(pa, center));
        return { f, ra: r, rb: r };
    }
    // An ellipse: its semi-axes the ones through its vertices ((x/a)² + (y/b)² = 1 at each, linear in 1/a² and
    // 1/b²; scaled alike through a whole one's one vertex), its plane through both of them.
    const level = (x: number, y: number, a = ra, b = rb) => (x / a) ** 2 + (y / b) ** 2;
    // How far a point is off the ellipse, to first order: its level's departure from 1 over the level's gradient.
    const offOf = ([x, y]: readonly number[], a = ra, b = rb) => Math.abs(level(x, y, a, b) - 1) / hypot2(2 * x / a ** 2, 2 * y / b ** 2);
    for (const [x, y, h] of whole ? [local(pa)] : [local(pa), local(pb)]) off(hypot2(h, offOf([x, y])));
    if (!whole) {
        // Two vertices at heights further apart than the band the validator gives an arc's two ends together
        // (as for a circle above; the plane through their middle height leaves each half of it): the plane turned
        // about the line square to their chord through the center, so it holds both, when that turn is within the
        // tolerance cap (ABC 00069758: 4e-11 apart on an ellipse whose ends may be 6e-12 off).
        const ha = local(pa)[2], hb = local(pb)[2], r = Math.max(ra, rb);
        const chord = vec.unit(vec.sub(pb, pa));
        const band = WELD_REL * hypot3(2 * r, 2 * r, 2 * r);
        if (Math.abs(ha - hb) > band && Math.abs(ha - hb) <= TOLERANCE_CAP_REL * r && Math.abs(vec.dot(chord, f.z)) < 1) {
            const z = vec.unit(vec.sub(f.z, vec.mul(chord, vec.dot(f.z, chord))));
            const x = vec.unit(vec.sub(f.x, vec.mul(z, vec.dot(f.x, z))));
            const mid = vec.mul(vec.add(pa, pb), 0.5);
            f = { o: vec.sub(f.o, vec.mul(z, vec.dot(vec.sub(f.o, mid), z))), x, y: vec.cross(z, x), z };
        }
    }
    const ends = whole ? [local(pa)] : [local(pa), local(pb)];
    const fits: [number, number][] = [];
    if (ends.length === 1) {
        const k = Math.sqrt(level(ends[0][0], ends[0][1]));
        if (k > 0) fits.push([ra * k, rb * k]);
    } else {
        const [[x1, y1], [x2, y2]] = ends.map(([x, y]) => [x * x, y * y]);
        const det = x1 * y2 - x2 * y1;
        const A = (y2 - y1) / det, B = (x1 - x2) / det;
        if (Number.isFinite(A) && Number.isFinite(B) && A > 0 && B > 0) fits.push([1 / Math.sqrt(A), 1 / Math.sqrt(B)]);
        // Both axes scaled alike through them, when that takes both onto it (their levels alike): two vertices
        // nearly mirror images across an axis pin one condition only, and the solve above is then ill-conditioned
        // (ABC 00069758: it lands 5e-9 off a 7.6e-4 ellipse), so each candidate is judged by how far it leaves them.
        const [l1, l2] = ends.map(([x, y]) => level(x, y));
        const k = Math.sqrt((l1 + l2) / 2);
        if (k > 0 && Math.abs(l1 - l2) <= TOLERANCE_CAP_REL * Math.abs(l1 + l2)) fits.push([ra * k, rb * k]);
    }
    // Near the file's own (within the tolerance cap), the one that leaves the vertices nearest it.
    const near = (q: [number, number]) => Math.abs(q[0] - ra) <= TOLERANCE_CAP_REL * ra && Math.abs(q[1] - rb) <= TOLERANCE_CAP_REL * rb;
    const worst = (q: [number, number]) => maxOf(ends.map((e) => offOf(e, q[0], q[1])));
    const fit = fits.filter(near).sort((p, q) => worst(p) - worst(q))[0];
    if (!fit) return { f: frame, ra, rb };
    return { f: { ...f, o: vec.add(f.o, vec.mul(f.z, ends.reduce((t, e) => t + e[2], 0) / ends.length)) }, ra: fit[0], rb: fit[1] };
}
