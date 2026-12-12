/**
 * Position along a plane curve given by its heading: p(b) − p(a) = ∫ₐᵇ
 * (cos θ(s), sin θ(s)) ds, by 16-point Gauss–Legendre quadrature on pieces
 * over which the heading turns at most a quarter radian (so each piece is
 * exact to a double's precision).
 *
 * @internal
 */
export type P2 = [number, number];

/** The nodes and weights of 16-point Gauss–Legendre quadrature on [−1, 1] (half of them: the rule is symmetric). */
const GL_X = [0.0950125098376374, 0.2816035507792589, 0.4580167776572274, 0.6178762444026438, 0.7554044083550030, 0.8656312023878318, 0.9445750230732326, 0.9894009349916499];
const GL_W = [0.1894506104550685, 0.1826034150449236, 0.1691565193950025, 0.1495959888165767, 0.1246289712555339, 0.0951585116824928, 0.0622535239386479, 0.0271524594117541];

/** Samples taken to bound how far the heading turns between `a` and `b`. */
const PROBES = 32;
/** The most the heading may turn over one quadrature piece. */
const MAX_TURN = 0.25;

/**
 * ∫ₐᵇ g(s) ds for a smooth g, on `n` equal pieces.
 *
 * @internal
 */
export function gaussLegendre(g: (s: number) => number, a: number, b: number, n = 1): number {
    let sum = 0;
    const h = (b - a) / n;
    for (let i = 0; i < n; i++) {
        const mid = a + (i + 0.5) * h, half = h / 2;
        for (let j = 0; j < GL_X.length; j++) sum += GL_W[j] * half * (g(mid - GL_X[j] * half) + g(mid + GL_X[j] * half));
    }
    return sum;
}

/** The number of pieces that keeps the heading's turn per piece under MAX_TURN. */
function piecesFor(theta: (s: number) => number, a: number, b: number): number {
    let turn = 0, prev = theta(a);
    for (let i = 1; i <= PROBES; i++) {
        const t = theta(a + ((b - a) * i) / PROBES);
        turn += Math.abs(t - prev);
        prev = t;
    }
    // The probes can miss a wiggle shorter than their spacing; the extra
    // factor keeps a piece well inside the turn the probes saw.
    return Math.max(1, Math.ceil((1.5 * turn) / MAX_TURN));
}

/**
 * p(b) − p(a) for a curve whose heading at arc length s is `theta(s)`.
 *
 * @internal
 */
export function chord(theta: (s: number) => number, a: number, b: number): P2 {
    if (a === b) return [0, 0];
    const n = piecesFor(theta, a, b);
    let x = 0, y = 0;
    const h = (b - a) / n;
    for (let i = 0; i < n; i++) {
        const mid = a + (i + 0.5) * h, half = h / 2;
        for (let j = 0; j < GL_X.length; j++) {
            const t0 = theta(mid - GL_X[j] * half), t1 = theta(mid + GL_X[j] * half);
            x += GL_W[j] * half * (Math.cos(t0) + Math.cos(t1));
            y += GL_W[j] * half * (Math.sin(t0) + Math.sin(t1));
        }
    }
    return [x, y];
}
