/**
 * Springback: the bend a brake must form so that, released, a metal sheet
 * opens to the bend as drawn. A reading for the brake operator; the model
 * stays as drawn.
 *
 * The forming radius `Rᵢ` comes from the elastic springback estimate of
 * pure bending,
 *
 *     Rᵢ / R_f = 4x³ − 3x + 1,    x = Rᵢ·Y / (E·t),
 *
 * (`R_f` the drawn inside radius, `Y` the yield strength, `E` the elastic
 * modulus, `t` the thickness), solved for `Rᵢ` by Newton–Raphson iteration
 * kept inside a bisection bracket. The angle keeps the neutral layer's
 * length: `θᵢ·(Rᵢ + K·t) = θ_f·(R_f + K·t)`.
 *
 * It is a lower bound: pure bending, an elastic–perfectly plastic
 * material with no work hardening, and no allowance for the die; an air
 * bend springs back more. A shop's own figures replace it.
 */
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { dinKFactor } from '../folding/BendAllowance';
import type { SheetStock } from './SheetStock';

/**
 * How to form a bend so that it springs back to the bend as drawn: the
 * angle and inside radius the brake forms it to.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Springback {
    /** The fold angle to form, degrees: more than the drawn angle. */
    readonly formDegrees: number;
    /** The inside radius to form: less than the drawn radius. */
    readonly formRadius: number;
}

/** Newton–Raphson steps before the root is taken as found. */
const MAX_STEPS = 64;

/**
 * The springback of `material` at a bend of `bend.degrees` (the fold
 * angle as drawn, more than 0 and at most 180) and inside radius
 * `bend.radius`: the angle and radius to form it to (see the module
 * note). `null` when the material gives no `yieldStrength` or
 * `elasticModulus` (springback is read for metals), or a number is out of
 * range. Stresses in pascals, lengths in meters. `K` is the material's
 * `kFactor`, else DIN 6935's at the drawn radius. A sharp bend
 * (radius 0) is formed as drawn: the estimate has nothing to spring.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function springback(
    material: Pick<SheetStock, 'thickness' | 'kFactor' | 'yieldStrength' | 'elasticModulus'>,
    bend: {
        /** The fold angle as drawn, in degrees. */
        readonly degrees: number;
        /** The inside radius as drawn. */
        readonly radius: number;
    },
): Springback | null {
    const { thickness: t, yieldStrength: Y, elasticModulus: E } = material;
    const { degrees, radius: Rf } = bend;
    if (!(t > 0 && Number.isFinite(t)) || !(Y !== undefined && Y > 0 && Number.isFinite(Y))
        || !(E !== undefined && E > 0 && Number.isFinite(E))
        || !(degrees > 0 && degrees <= 180) || !(Rf >= 0 && Number.isFinite(Rf))) return null;
    const Ri = formingRadius(Rf, Y / (E * t));
    const K = material.kFactor ?? dinKFactor(Rf, t);
    const neutral = (r: number) => r + K * t;
    // A sharp bend with K = 0 has no neutral-layer length either way.
    const formDegrees = neutral(Ri) > 0 ? (degrees * neutral(Rf)) / neutral(Ri) : degrees;
    return { formDegrees, formRadius: Ri };
}

/**
 * The root `Rᵢ` of `Rᵢ − R_f·g(c·Rᵢ)`, `g(x) = 4x³ − 3x + 1`, in
 * `[0, min(R_f, 1/(2c)))`: `g` falls from 1 to 0 there, so the root is
 * one. Newton–Raphson from `R_f`, a step leaving the bracket bisected.
 */
function formingRadius(Rf: number, c: number): number {
    if (Rf === 0) return 0;
    const g = (x: number) => 4 * x ** 3 - 3 * x + 1;
    const dg = (x: number) => 12 * x ** 2 - 3;
    const h = (r: number) => r - Rf * g(c * r);
    let lo = 0;
    let hi = Math.min(Rf, 1 / (2 * c));
    let r = hi;
    for (let i = 0; i < MAX_STEPS; i++) {
        const v = h(r);
        if (v > 0) hi = r; else lo = r;
        const slope = 1 - Rf * c * dg(c * r); // > 0: g falls
        let next = r - v / slope;
        if (!(next > lo && next < hi)) next = (lo + hi) / 2;
        if (Math.abs(next - r) <= RESOLUTION_REL * Rf) return next;
        r = next;
    }
    return r;
}
