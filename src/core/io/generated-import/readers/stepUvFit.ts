/**
 * A trim's curve in `(u, v)` fitted as cubic pieces on its face's
 * surface, for the STEP reader (`stepBrep.ts`, ADR-131).
 * @internal
 */
import { bezierPoint, nurbsDomain, nurbsSurfacePoint, type ImportBezier } from '../importNurbs';
import type { ImportNurbsSurface, Vec3 } from '../ImportIR';
import type { TrimChain } from './rhino3dmTrims';
import { RESOLUTION_REL } from '../../../math/tolerances/basis';
import { STEP_TRIM_AIM_DEPTH, STEP_TRIM_FIT_DEPTH, STEP_TRIM_TANGENT_STEP } from '../../../math/tolerances/io';
import { hypot2, hypot3 } from '../../../math/hypot';

const dist = (a: readonly number[], b: readonly number[]) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const sub2 = (a: [number, number], b: [number, number]): [number, number] => [a[0] - b[0], a[1] - b[1]];

/**
 * A trim's curve in `(u, v)`, `uvAt(f)` for `f` from 0 to 1, fitted as
 * cubic pieces (Hermite: the ends and their tangents the trim's own),
 * one or more between each pair of `breaks`, halved until the surface's
 * image of each lies within a quarter of `fitTol` of `target(f)`, the
 * trim's own point, and within `aim` of the image of `uvAt(f)`, the trim's
 * own place on the surface, for the first {@link STEP_TRIM_AIM_DEPTH}
 * halvings. `target` may lie off the surface (an edge within its tolerance
 * of it), so only the first is a check: `null` when a piece does not meet
 * it at the depth limit.
 * @internal
 */
export function fitUvChain(
    uvAt: (f: number) => [number, number], target: (f: number) => Vec3, nurbs: ImportNurbsSurface, breaks: number[], fitTol: number, aim: number,
): TrimChain | null {
    const out: ImportBezier[] = [];
    // Every control inside the domain (to its resolution, as the oracle checks), so the piece is: a piece that
    // fits but whose tangents carry a control past a side (an edge carried onto the surface along one, its
    // inversions held to the domain) is halved, which shortens them; only at the last depth is a control moved
    // onto the side.
    const [u0, u1, v0, v1] = nurbsDomain(nurbs);
    const slack = RESOLUTION_REL * hypot2(u1 - u0, v1 - v0);
    const within = (q: readonly number[]) => q[0] >= u0 - slack && q[0] <= u1 + slack && q[1] >= v0 - slack && q[1] <= v1 + slack;
    const onto = (q: readonly number[]): [number, number, number] => [Math.min(u1, Math.max(u0, q[0])), Math.min(v1, Math.max(v0, q[1])), 0];
    const piece = (fa: number, fb: number, depth: number): boolean => {
        const h = (fb - fa) * STEP_TRIM_TANGENT_STEP;
        const a = uvAt(fa), b = uvAt(fb);
        // An end held at a side of the domain (the edge a hair outside the surface there, its inversions clamped)
        // does not move off it over the first step though the trim does a little further on: its tangent is then
        // taken over an eighth of the piece, scaled to the step (the Offset wall cap of a cone-like sheet).
        // Held: still across the side, though the piece runs mostly that way (a trim along the side is not).
        const ab = sub2(b, a), len = Math.hypot(...ab);
        const held = (d: [number, number], q: [number, number]) =>
            (d[0] === 0 && (q[0] <= u0 || q[0] >= u1) && Math.abs(ab[0]) > len / 2) || (d[1] === 0 && (q[1] <= v0 || q[1] >= v1) && Math.abs(ab[1]) > len / 2);
        const longer = (d: [number, number]) => d.map((x) => (x * h * 8) / (fb - fa)) as [number, number];
        let da = sub2(uvAt(fa + h), a), db = sub2(b, uvAt(fb - h));
        if (held(da, a)) da = longer(sub2(uvAt(fa + (fb - fa) / 8), a));
        if (held(db, b)) db = longer(sub2(b, uvAt(fb - (fb - fa) / 8)));
        const k = (fb - fa) / (3 * h);
        const z: ImportBezier = {
            controls: [[a[0], a[1], 0], [a[0] + da[0] * k, a[1] + da[1] * k, 0], [b[0] - db[0] * k, b[1] - db[1] * k, 0], [b[0], b[1], 0]],
            weights: [1, 1, 1, 1],
        };
        let worst = 0, off = 0;
        const aimed = depth < STEP_TRIM_AIM_DEPTH;
        for (let i = 1; i < 8; i++) {
            const w = bezierPoint(z, i / 8);
            const f = fa + ((fb - fa) * i) / 8;
            const at = nurbsSurfacePoint(nurbs, w[0], w[1]);
            worst = Math.max(worst, dist(at, target(f)));
            if (aimed && off <= aim) { const t = uvAt(f); off = Math.max(off, dist(at, nurbsSurfacePoint(nurbs, t[0], t[1]))); }
        }
        if (worst > fitTol / 4 || off > aim) {
            if (depth >= STEP_TRIM_FIT_DEPTH) return false;
            const mid = (fa + fb) / 2;
            return piece(fa, mid, depth + 1) && piece(mid, fb, depth + 1);
        }
        if (!z.controls.every(within)) {
            if (depth < STEP_TRIM_FIT_DEPTH) return piece(fa, (fa + fb) / 2, depth + 1) && piece((fa + fb) / 2, fb, depth + 1);
            z.controls = [onto(z.controls[0]), onto(z.controls[1]), onto(z.controls[2]), onto(z.controls[3])];
        }
        out.push(z);
        return true;
    };
    for (let i = 0; i + 1 < breaks.length; i++) if (!piece(breaks[i], breaks[i + 1], 0)) return null;
    return out;
}
