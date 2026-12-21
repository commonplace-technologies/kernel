/**
 * An IR shell face's trim as the kernel's: split out of `buildFromImportIR.ts`.
 * @internal
 */
import type { ImportShellTrim, ImportSurfaceFace } from './ImportIR';
import type { ParametricTrimCurve } from '../../half-edge/ParametricTrim';
import { TRIM_JOIN_REL } from '../../math/tolerances/io';
import { hypot2 } from '../../math/hypot';

/**
 * An IR trim as the kernel's (ADR-006 addendum); its tolerance in meters. A control that stands outside the
 * surface's domain by no more than {@link TRIM_JOIN_REL} of the domain's diagonal is moved onto the domain's
 * edge: a trim fitted along the edge of a thin domain rounds off it by that much, and rule 27(e) measures each
 * direction by its own width, so a rounding across a domain 1e-4 wide refused the whole shell (ABC 72779).
 * @internal
 */
export function kernelTrim(t: ImportShellTrim, scale: number, n?: ImportSurfaceFace['nurbs']): ParametricTrimCurve {
    const box = n ? trimDomain(n) : null;
    const into = (q: readonly number[]): [number, number] => {
        if (!box) return [q[0], q[1]];
        const pull = (x: number, lo: number, hi: number) => (x < lo && lo - x <= box.slack ? lo : x > hi && x - hi <= box.slack ? hi : x);
        return [pull(q[0], box.u0, box.u1), pull(q[1], box.v0, box.v1)];
    };
    return {
        type: 'parametric-rational-bezier-cubic',
        pieces: t.pieces.map(({ controls: [a, b, c, d], weights: [wa, wb, wc, wd] }) => ({
            controls: [into(a), into(b), into(c), into(d)],
            weights: [wa, wb, wc, wd],
        })),
        tolerance: t.tolerance * scale,
    };
}

/** A NURBS surface's parameter domain (its knot vectors' inner ends) and {@link TRIM_JOIN_REL} of its diagonal. */
function trimDomain(n: ImportSurfaceFace['nurbs']): { u0: number; u1: number; v0: number; v1: number; slack: number } | null {
    const u0 = n.knotsU[n.degreeU], u1 = n.knotsU[n.countU], v0 = n.knotsV[n.degreeV], v1 = n.knotsV[n.countV];
    if (![u0, u1, v0, v1].every(Number.isFinite) || !(u1 > u0) || !(v1 > v0)) return null;
    return { u0, u1, v0, v1, slack: TRIM_JOIN_REL * hypot2(u1 - u0, v1 - v0) };
}
