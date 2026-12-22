/**
 * ADR-134 D1 (S1) — a cylinder or cone face the reader cannot take as the kernel's ruled face (an oblique or
 * partial outline, a rim another curved face shares, holes) read as a cut ruled face (`trimmed-rail`) on the
 * surface's own rails: two circles round its axis, square to it, at the face's lowest and highest `m`, over the
 * angle its loops span. The loops are the face's own edges, unchanged; the rails only carry the surface, so they
 * stand a little clear of the loops (a curved edge can bulge past its samples).
 *
 * The NURBS form and its trims stay beside the rails: the builder tries the rails first and falls back to the
 * trimmed patch when the shell does not build or validate with them.
 * @internal
 */
import type { ImportAnalyticSurface, ImportShellArc, Vec3 } from '../ImportIR';
import type { RevolvedSurface } from './stepSurface';
import * as libm from '../../../math/fdlibm';

/** How far past the loops' extent the rails stand, as a fraction of that extent (both ways). */
const RAIL_PAD = 0.02;

/**
 * The rails of a cylinder or cone face whose loops pass through `points`, or `null` when it has none: a face
 * round the whole axis (its loops would cross the rails' start), on any other surface, or whose near rail
 * would reach a cone's apex. `reversed`: the face's front is against the surface's (its loops run the other
 * way in `(θ, m)`), so the rails are exchanged, which turns `S_u × S_v` over.
 * @internal
 */
export function trimmedRailsOf(s: RevolvedSurface, points: readonly Vec3[], reversed: boolean, tol: number): { a: ImportShellArc; b: ImportShellArc } | null {
    const md = s.meridian;
    if ((s.type !== 'CYLINDRICAL_SURFACE' && s.type !== 'CONICAL_SURFACE') || md.kind !== 'line' || points.length < 3) return null;
    const ls = points.map((p) => s.local(p));
    // The angle the loops span: the circle less its widest empty gap.
    const th = ls.map((l) => l.theta).sort((x, y) => x - y);
    let gap = th[0] + 2 * Math.PI - th[th.length - 1], start = th[0];
    for (let i = 1; i < th.length; i++) if (th[i] - th[i - 1] > gap) { gap = th[i] - th[i - 1]; start = th[i]; }
    const span = 2 * Math.PI - gap;
    const padT = Math.min(RAIL_PAD * span, gap / 4);
    if (!(span > 0) || !(gap > 4 * padT) || !(padT > 0)) return null;
    let mLo = Infinity, mHi = -Infinity;
    for (const l of ls) { mLo = Math.min(mLo, l.m); mHi = Math.max(mHi, l.m); }
    const padM = RAIL_PAD * (mHi - mLo);
    if (!(padM > 0)) return null;
    mLo -= padM; mHi += padM;
    const rail = (m: number): ImportShellArc | null => {
        const [rho, z] = s.meridianAt(m);
        if (!(rho > tol)) return null;
        const f = s.frame;
        return {
            center: [f.o[0] + f.z[0] * z, f.o[1] + f.z[1] * z, f.o[2] + f.z[2] * z],
            normal: [...f.z], refAxis: [...f.x], radius: rho,
            startAngle: start - padT, sweepAngle: span + 2 * padT,
        };
    };
    const lo = rail(mLo), hi = rail(mHi);
    if (!lo || !hi) return null;
    // `S_u` turns with θ and `S_v` runs low to high `m`: `S_u × S_v` is the surface's own `∂θ × ∂m`.
    return reversed ? { a: hi, b: lo } : { a: lo, b: hi };
}

/** {@link trimmedRailsOf} for a face the reader holds, as the shell face's `rails` (nothing when it has none).
 * @internal
 */
export function railsOf(face: { surface: RevolvedSurface; reversed: boolean; loops: readonly { samples: readonly (readonly { p: Vec3 }[])[] }[] }, tol: number): { rails?: { a: ImportShellArc; b: ImportShellArc } } {
    const rails = trimmedRailsOf(face.surface, face.loops.flatMap((l) => l.samples.flat().map((q) => q.p)), face.reversed, tol);
    return rails ? { rails } : {};
}

/**
 * ADR-134 D5 — the cylinder or cone a face's `CYLINDRICAL_SURFACE` or `CONICAL_SURFACE` names, as the shell face's
 * `analytic` (nothing for any other surface): the reader's answer, kept on the built face whatever kind it is built as.
 * @internal
 */
export function analyticOf(s: RevolvedSurface): { analytic?: ImportAnalyticSurface } {
    const md = s.meridian;
    if ((s.type !== 'CYLINDRICAL_SURFACE' && s.type !== 'CONICAL_SURFACE') || md.kind !== 'line' || !(md.r0 >= 0)) return {};
    const f = s.frame;
    // ρ = r0 + slope·z along the frame's z: the axis runs the way ρ grows.
    const up = md.slope >= 0;
    const type = s.type === 'CYLINDRICAL_SURFACE' ? 'cylinder' : 'cone';
    if (type === 'cone' ? md.slope === 0 : md.slope !== 0) return {};
    return {
        analytic: {
            type, origin: [...f.o], axis: up ? [...f.z] : [-f.z[0], -f.z[1], -f.z[2]], x: [...f.x],
            radius: md.r0, semiAngle: libm.atan(Math.abs(md.slope)),
        },
    };
}
