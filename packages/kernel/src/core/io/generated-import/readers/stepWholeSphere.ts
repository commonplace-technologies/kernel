/**
 * A face that is a whole sphere (its one bound a `VERTEX_LOOP`): a seam
 * meridian is made for it, as Rhino's sphere has.
 * @internal
 */
import type { ImportNurbsCurve } from '../importNurbs';
import type { ImportNurbsSurface } from '../ImportIR';
import type { ShellFaceInput, ShellTrim } from './brepShell';
import type { TrimChain } from './rhino3dmTrims';
import { vec } from './stepGeometry';
import { arcAngle, arcOf, conicArc, type RevolvedSurface } from './stepSurface';
import { straight } from './stepTrimChains';

const TWO_PI = 2 * Math.PI;

/**
 * The seam of a whole sphere `s`, the meridian at θ = 0 from the south pole
 * to the north, and its face over it. `south`, `north` and `edge` are the
 * indices the poles and the seam take, and `held` makes the form the shell
 * holds of the sphere's.
 * @internal
 */
export function wholeSphereFace(
    s: RevolvedSurface, south: number, north: number, edge: number, poleTol: number, held: (n: ImportNurbsSurface) => ImportNurbsSurface,
): { seam: ImportNurbsCurve; face: Omit<ShellFaceInput, 'reversed'> } {
    const f = s.frame, r = s.meridianScale;
    // An arc in the x–z plane.
    const seam = conicArc({ o: f.o, x: f.x, y: f.z, z: vec.mul(f.y, -1) }, r, r, -Math.PI / 2, Math.PI);
    const up: ShellTrim = { edge, rev: false, sv: south, ev: north }, down: ShellTrim = { edge, rev: true, sv: north, ev: south };
    const pole = (w: number): ShellTrim => ({ edge: -1, rev: false, sv: w, ev: w });
    const u = arcOf(0, TWO_PI), v = arcOf(-Math.PI / 2, Math.PI), v0 = 0, v1 = v.n, u1 = u.n;
    const line = (a: [number, number], b: [number, number]): TrimChain => [straight(a, b)];
    return {
        seam,
        face: {
            closedU: true, closedV: false, nurbs: held(s.nurbs(u, -Math.PI / 2, Math.PI / 2, v, poleTol)),
            at: (uu, vv) => s.point(arcAngle(u, uu), arcAngle(v, vv)),
            loops: [{ outer: true, trims: [pole(south), up, pole(north), down] }],
            trimChains: [[line([0, v0], [u1, v0]), line([u1, v0], [u1, v1]), line([u1, v1], [0, v1]), line([0, v1], [0, v0])]],
        },
    };
}
