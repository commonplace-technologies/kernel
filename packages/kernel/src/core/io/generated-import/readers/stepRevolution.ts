/**
 * A `SURFACE_OF_REVOLUTION` as its exact NURBS form over an arc of its
 * turn, and the arc a pipe bend covers (`stepBrep.ts`).
 *
 * ISO 10303-42: `σ(u, v) = C(v)` turned by `u` about the axis.
 * @internal
 */
import type { ImportNurbsCurve } from '../importNurbs';
import type { ImportNurbsSurface, Vec3 } from '../ImportIR';
import { nurbsCurveDomain, nurbsCurvePoint } from '../importNurbs';
import { vec } from './stepGeometry';
import { arcNet, type Arc } from './stepSurface';
import { hypot2, hypot3 } from '../../../math/hypot';
import { RESOLUTION_REL } from '../../../math/tolerances/basis';
import * as libm from '../../../math/fdlibm';
import { maxOf } from '../../../lists';

const TWO_PI = 2 * Math.PI;
/** Points of the profile its winding is told by. */
const PROFILE_SAMPLES = 32;
const gap = (a: Vec3, b: Vec3) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const wrapPi = (x: number): number => x - TWO_PI * Math.ceil((x - Math.PI) / TWO_PI);

/**
 * `C` turned about the axis (through `o`, along `z`) over `arc`: a tensor product of the arc's rational quadratics and `C`.
 * @internal
 */
export function revolutionNet(c: ImportNurbsCurve, o: Vec3, z: Vec3, arc: Arc): ImportNurbsSurface {
    const net = arcNet(arc), n = c.controls.length;
    const controls: Vec3[] = [], weights: number[] = [];
    for (let i = 0; i < net.pts.length; i++) {
        const [cx, cy] = net.pts[i];
        for (let j = 0; j < n; j++) {
            const d = vec.sub(c.controls[j], o), h = vec.dot(d, z);
            const r = vec.sub(d, vec.mul(z, h));
            controls.push(vec.add(vec.add(vec.add(o, vec.mul(z, h)), vec.mul(r, cx)), vec.mul(vec.cross(z, r), cy)));
            weights.push(net.weights[i] * c.weights[j]);
        }
    }
    return { degreeU: 2, degreeV: c.degree, countU: net.pts.length, countV: n, controls, weights, knotsU: net.knots, knotsV: [...c.knots] };
}

/**
 * The turn `[from, to]` of a pipe bend: a face on a closed profile's
 * revolution bounded by two loops that each go once round the profile.
 * The surface is closed both ways there, and with no pcurve its loops
 * alone do not say which way round it goes; the way they run does. The
 * face lies to the left of its loops, so the one that runs as the profile
 * does is its far end (`sense`: the face's normal is the surface's).
 * `null` for any other face, which is read on the whole turn.
 * @internal
 */
export function bendTurn(c: ImportNurbsCurve, o: Vec3, z: Vec3, loops: readonly (readonly Vec3[])[], sense: boolean): [number, number] | null {
    const first = c.controls[0], last = c.controls[c.controls.length - 1], reach = maxOf(c.controls.map((p) => gap(p, first)));
    if (!(gap(first, last) <= RESOLUTION_REL * reach)) return null;
    const [d0, d1] = nurbsCurveDomain(c);
    const ring = Array.from({ length: PROFILE_SAMPLES }, (_, i) => nurbsCurvePoint(c, d0 + ((d1 - d0) * i) / PROFILE_SAMPLES) as Vec3);
    // The turn is measured from the profile's own half-plane: a profile lies in one.
    let x: Vec3 = [0, 0, 0];
    for (const p of ring) { const d = vec.sub(p, o); x = vec.add(x, vec.sub(d, vec.mul(z, vec.dot(d, z)))); }
    const len = gap(x, [0, 0, 0]);
    if (!(len > 0)) return null;
    x = vec.mul(x, 1 / len);
    const y = vec.cross(z, x);
    const local = (p: Vec3) => { const d = vec.sub(p, o), a = vec.dot(d, x), b = vec.dot(d, y); return { u: libm.atan2(b, a), r: hypot2(a, b), h: vec.dot(d, z) }; };
    const profile = ring.map(local);
    const rc = profile.reduce((s, q) => s + q.r, 0) / profile.length, hc = profile.reduce((s, q) => s + q.h, 0) / profile.length;
    /** How often a loop goes round the profile's middle, signed. */
    const winding = (qs: readonly { r: number; h: number }[]) => {
        let t = 0;
        qs.forEach((q, i) => { const w = qs[(i + 1) % qs.length]; t += wrapPi(libm.atan2(w.h - hc, w.r - rc) - libm.atan2(q.h - hc, q.r - rc)); });
        return Math.round(t / TWO_PI);
    };
    const own = winding(profile);
    if (Math.abs(own) !== 1) return null;
    const ends: { far: boolean; lo: number; hi: number }[] = [];
    for (const loop of loops) {
        const qs = loop.map(local), w = winding(qs);
        // Its angles, unwrapped along it: a loop that also goes round the axis bounds no bend.
        let u = qs[0].u, lo = u, hi = u;
        for (const q of qs) { u += wrapPi(q.u - u); lo = Math.min(lo, u); hi = Math.max(hi, u); }
        if (Math.abs(u + wrapPi(qs[0].u - u) - qs[0].u) > Math.PI) return null;
        if (w !== 0) ends.push({ far: (w === own) === sense, lo, hi });
    }
    if (ends.length !== 2 || ends[0].far === ends[1].far) return null;
    const [near, far] = ends[0].far ? [ends[1], ends[0]] : ends;
    const turn = Math.ceil((near.lo - far.lo) / TWO_PI) * TWO_PI;
    const to = Math.max(near.hi, far.hi + turn);
    return to - near.lo < TWO_PI ? [near.lo, to] : null;
}
