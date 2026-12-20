// An independent reference for the civil alignment tests: every curve is
// rebuilt here from its definition, not from the package's code. A
// transition's curvature is written straight from its shape, its heading
// is the closed-form integral of that curvature, and its point is the
// integral of (cos θ, sin θ) by Romberg integration (the trapezoid rule
// refined by Richardson extrapolation), a different quadrature from the
// package's Gauss–Legendre rule. Nothing here imports the package.

/**
 * ∫ₐᵇ f by Romberg integration, to a relative tolerance.
 * @internal
 */
export function romberg(f: (x: number) => number, a: number, b: number, tol = 1e-14, maxLevels = 22): number {
    if (a === b) return 0;
    let h = b - a;
    let prev = [(h / 2) * (f(a) + f(b))];
    for (let n = 1; n < maxLevels; n++) {
        h /= 2;
        let sum = 0;
        for (let k = 1; k < 1 << n; k += 2) sum += f(a + k * h);
        const row = [prev[0] / 2 + h * sum];
        for (let m = 1; m <= n; m++) row.push(row[m - 1] + (row[m - 1] - prev[m - 1]) / (4 ** m - 1));
        if (n >= 4 && Math.abs(row[n] - prev[n - 1]) <= tol * Math.max(1, Math.abs(row[n]))) return row[n];
        prev = row;
    }
    return prev[prev.length - 1];
}

/**
 * A transition shape g on t ∈ [0, 1] (0 to 1), its integral G(t) = ∫₀ᵗ g and its derivative.
 * @internal
 */
export interface Shape { g(t: number): number; G(t: number): number; dg(t: number): number }

/**
 * The transition shapes, as the railway and road literature defines them.
 * @internal
 */
export const SHAPES = {
    /** Linear (the clothoid's curvature, a linear cant ramp). */
    linear: { g: (t) => t, G: (t) => (t * t) / 2, dg: () => 1 },
    /** Helmert (Schramm's parabola): two quadratic halves meeting at t = ½. */
    helmert: {
        g: (t) => (t <= 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2),
        G: (t) => (t <= 0.5 ? (2 * t ** 3) / 3 : t - 0.5 + (2 * (1 - t) ** 3) / 3),
        dg: (t) => (t <= 0.5 ? 4 * t : 4 * (1 - t)),
    },
    /** Bloss: the cubic with zero slope at both ends. */
    bloss: { g: (t) => 3 * t * t - 2 * t ** 3, G: (t) => t ** 3 - t ** 4 / 2, dg: (t) => 6 * t - 6 * t * t },
    /** Cosine (half-wave). */
    cosine: { g: (t) => (1 - Math.cos(Math.PI * t)) / 2, G: (t) => t / 2 - Math.sin(Math.PI * t) / (2 * Math.PI), dg: (t) => (Math.PI / 2) * Math.sin(Math.PI * t) },
    /** Sine (Klein's full-wave). */
    sine: { g: (t) => t - Math.sin(2 * Math.PI * t) / (2 * Math.PI), G: (t) => (t * t) / 2 + (Math.cos(2 * Math.PI * t) - 1) / (4 * Math.PI * Math.PI), dg: (t) => 1 - Math.cos(2 * Math.PI * t) },
    /** Viennese bend's septic: zero slope and zero second derivative at both ends. */
    viennese: {
        g: (t) => 35 * t ** 4 - 84 * t ** 5 + 70 * t ** 6 - 20 * t ** 7,
        G: (t) => 7 * t ** 5 - 14 * t ** 6 + 10 * t ** 7 - 2.5 * t ** 8,
        dg: (t) => 140 * t ** 3 - 420 * t ** 4 + 420 * t ** 5 - 140 * t ** 6,
    },
} satisfies Record<string, Shape>;

/**
 * The Viennese bend's cant term. The bend is designed so the line through
 * the vehicle's center of gravity, at height h above the rails, follows the
 * septic transition; canting by ψ moves that line left by h·ψ, and a
 * curve offset left by n(s) curves by κ + n''(s). So the track curves by
 * κ_g − h·ψ''(s), and with ψ = ψ₀ + Δψ·S(t), S the septic,
 * ψ'' = Δψ·S''(t)/L² = 420·Δψ·(t² − 4t³ + 5t⁴ − 2t⁵)/L².
 */
const vienneseCantShape = { q: (t: number) => t * t - 4 * t ** 3 + 5 * t ** 4 - 2 * t ** 5, Q: (t: number) => t ** 3 / 3 - t ** 4 + t ** 5 - t ** 6 / 3 };

/**
 * A spiral transition from radius r0 to r1 (0 = straight; + turns left), its points by Romberg integration.
 * @internal
 */
export interface ReferenceSpiral {
    curvature(s: number): number;
    heading(s: number): number;
    point(s: number): [number, number];
}

/**
 * Builds a {@link ReferenceSpiral} of `shape`; `viennese` adds the Viennese bend's cant term.
 * @internal
 */
export function referenceSpiral(
    shape: Shape, start: readonly [number, number], direction: number, r0: number, r1: number, L: number,
    viennese?: { gravityHeight: number; cantStart: number; cantEnd: number },
): ReferenceSpiral {
    const k0 = r0 === 0 ? 0 : 1 / r0, k1 = r1 === 0 ? 0 : 1 / r1;
    const c = viennese ? -420 * viennese.gravityHeight * (viennese.cantEnd - viennese.cantStart) / (L * L) : 0;
    const curvature = (s: number) => { const t = s / L; return k0 + (k1 - k0) * shape.g(t) + c * vienneseCantShape.q(t); };
    const heading = (s: number) => { const t = s / L; return direction + L * (k0 * t + (k1 - k0) * shape.G(t) + c * vienneseCantShape.Q(t)); };
    const integrate = (f: (s: number) => number, s: number) =>
        // Split at the middle so the Helmert curve's kink in κ' falls on a node.
        s <= L / 2 ? romberg(f, 0, s) : romberg(f, 0, L / 2) + romberg(f, L / 2, s);
    return {
        curvature, heading,
        point: (s) => [start[0] + integrate((u) => Math.cos(heading(u)), s), start[1] + integrate((u) => Math.sin(heading(u)), s)],
    };
}

/**
 * The textbook spiral–curve–spiral layout (symmetric clothoids of length
 * Ls either side of a circular arc of radius R, deflection Δ at the PI):
 * θs = Ls/2R, the spiral's end (Xs, Ys) by the Fresnel integrals' Taylor
 * series, the shift p = Ys − R(1 − cos θs), k = Xs − R·sin θs, the
 * tangent length Ts = (R + p)·tan(Δ/2) + k and the external
 * Es = (R + p)/cos(Δ/2) − R. Left turns only (Δ > 0).
 * @internal
 */
export function spiralCurveSpiral(R: number, Ls: number, delta: number) {
    const th = Ls / (2 * R);
    // ∫₀^Ls cos(s²/2RLs) ds and ∫ sin: series in θs, terms to θs⁹ (error ~θs¹⁰/10⁷).
    const Xs = Ls * (1 - th ** 2 / 10 + th ** 4 / 216 - th ** 6 / 9360 + th ** 8 / 685440);
    const Ys = Ls * (th / 3 - th ** 3 / 42 + th ** 5 / 1320 - th ** 7 / 75600 + th ** 9 / 6894720);
    const p = Ys - R * (1 - Math.cos(th));
    const k = Xs - R * Math.sin(th);
    return { th, Xs, Ys, p, k, Ts: (R + p) * Math.tan(delta / 2) + k, Es: (R + p) / Math.cos(delta / 2) - R, Lc: R * (delta - 2 * th) };
}
