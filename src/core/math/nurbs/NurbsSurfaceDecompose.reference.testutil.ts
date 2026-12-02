/**
 * The surface decomposition as `NurbsSurfaceMath` made it before the NURBS
 * core (repeated single-knot insertion over the whole homogeneous net),
 * kept to hold the core's decomposition to it bit for bit.
 */
import type { ImportNurbsSurface } from '../../io/generated-import/ImportIR';

type HomogeneousNet = [number, number, number, number][][];

/**
 * The homogeneous Bézier patches, `[i][j]` flat `(x·w, y·w, z·w, w)` row-major along u.
 * @internal
 */
export function decomposeReference(nurbs: ImportNurbsSurface): number[][][] {
    const p = nurbs.degreeU, q = nurbs.degreeV;
    let H: HomogeneousNet = [];
    for (let i = 0; i < nurbs.countU; i++) {
        const row: [number, number, number, number][] = [];
        for (let j = 0; j < nurbs.countV; j++) {
            const idx = i * nurbs.countV + j;
            const P = nurbs.controls[idx];
            const w = nurbs.weights[idx];
            row.push([P[0] * w, P[1] * w, P[2] * w, w]);
        }
        H.push(row);
    }
    const U: number[] = [...nurbs.knotsU];
    const distinctInternalU = collectDistinctInternalKnots(U, p, nurbs.countU);
    for (const u of distinctInternalU) {
        let s = countMultiplicity(U, u);
        while (s < p) { H = insertKnotInU(H, U, u, p); s++; }
    }
    const V: number[] = [...nurbs.knotsV];
    const distinctInternalV = collectDistinctInternalKnots(V, q, nurbs.countV);
    for (const v of distinctInternalV) {
        let s = countMultiplicity(V, v);
        while (s < q) { H = insertKnotInV(H, V, v, q); s++; }
    }
    const out: number[][][] = [];
    for (let pi = 0; pi <= distinctInternalU.length; pi++) {
        const strip: number[][] = [];
        for (let pj = 0; pj <= distinctInternalV.length; pj++) {
            const flat: number[] = [];
            for (let i = 0; i <= p; i++) for (let j = 0; j <= q; j++) flat.push(...H[pi * p + i][pj * q + j]);
            strip.push(flat);
        }
        out.push(strip);
    }
    return out;
}

function insertKnotInU(
    H: HomogeneousNet,
    U: number[],
    u: number,
    p: number,
): HomogeneousNet {
    const k = findKnotInsertionSpan(U, u);
    if (k < 0) {
        throw new Error(
            `insertKnotInU: knot ${u} not in any non-degenerate span of U`,
        );
    }

    // Compute α_i for i = k-p+1..k. Same for every v-column.
    const alphas: number[] = [];
    for (let i = k - p + 1; i <= k; i++) {
        const denom = U[i + p] - U[i];
        alphas.push(denom === 0 ? 0 : (u - U[i]) / denom);
    }

    // Build new net. New row count = old row count + 1. The new rows
    // sit in positions [k-p+1 .. k]; rows [0..k-p] and [k..n] are
    // copied unchanged (per Piegl §5.2 single-knot insertion).
    const newH: HomogeneousNet = [];
    const oldRowCount = H.length;
    const colCount = H[0].length;
    // Rows [0..k-p].
    for (let i = 0; i <= k - p; i++) {
        newH.push(H[i].map((h) => [h[0], h[1], h[2], h[3]] as [number, number, number, number]));
    }
    // New Q rows replacing H[k-p+1..k].
    for (let qIdx = 0; qIdx < p; qIdx++) {
        const i = k - p + 1 + qIdx;
        const alpha = alphas[qIdx];
        const row: [number, number, number, number][] = [];
        for (let j = 0; j < colCount; j++) {
            const Hi = H[i][j];
            const Hi1 = H[i - 1][j];
            row.push([
                alpha * Hi[0] + (1 - alpha) * Hi1[0],
                alpha * Hi[1] + (1 - alpha) * Hi1[1],
                alpha * Hi[2] + (1 - alpha) * Hi1[2],
                alpha * Hi[3] + (1 - alpha) * Hi1[3],
            ]);
        }
        newH.push(row);
    }
    // Rows [k..oldRowCount-1].
    for (let i = k; i < oldRowCount; i++) {
        newH.push(H[i].map((h) => [h[0], h[1], h[2], h[3]] as [number, number, number, number]));
    }

    // Insert u into U at position k+1.
    U.splice(k + 1, 0, u);

    return newH;
}

function insertKnotInV(
    H: HomogeneousNet,
    V: number[],
    v: number,
    p: number,
): HomogeneousNet {
    const k = findKnotInsertionSpan(V, v);
    if (k < 0) {
        throw new Error(
            `insertKnotInV: knot ${v} not in any non-degenerate span of V`,
        );
    }

    const alphas: number[] = [];
    for (let j = k - p + 1; j <= k; j++) {
        const denom = V[j + p] - V[j];
        alphas.push(denom === 0 ? 0 : (v - V[j]) / denom);
    }

    // Build new net. Each row grows by one entry in v (= +1 column).
    const newH: HomogeneousNet = [];
    const rowCount = H.length;
    const oldColCount = H[0].length;
    for (let i = 0; i < rowCount; i++) {
        const oldRow = H[i];
        const newRow: [number, number, number, number][] = [];
        // Columns [0..k-p].
        for (let j = 0; j <= k - p; j++) {
            const h = oldRow[j];
            newRow.push([h[0], h[1], h[2], h[3]]);
        }
        // New Q columns replacing oldRow[k-p+1..k].
        for (let qIdx = 0; qIdx < p; qIdx++) {
            const j = k - p + 1 + qIdx;
            const alpha = alphas[qIdx];
            const Hj = oldRow[j];
            const Hj1 = oldRow[j - 1];
            newRow.push([
                alpha * Hj[0] + (1 - alpha) * Hj1[0],
                alpha * Hj[1] + (1 - alpha) * Hj1[1],
                alpha * Hj[2] + (1 - alpha) * Hj1[2],
                alpha * Hj[3] + (1 - alpha) * Hj1[3],
            ]);
        }
        // Columns [k..oldColCount-1].
        for (let j = k; j < oldColCount; j++) {
            const h = oldRow[j];
            newRow.push([h[0], h[1], h[2], h[3]]);
        }
        newH.push(newRow);
    }

    V.splice(k + 1, 0, v);
    return newH;
}

function findKnotInsertionSpan(U: readonly number[], u: number): number {
    let k = -1;
    for (let i = 0; i < U.length - 1; i++) {
        if (U[i] <= u && u < U[i + 1]) k = i;
    }
    return k;
}

function countMultiplicity(U: readonly number[], u: number): number {
    let s = 0;
    for (const v of U) if (v === u) s++;
    return s;
}

function collectDistinctInternalKnots(
    U: readonly number[],
    p: number,
    count: number,
): number[] {
    const distinct: number[] = [];
    // Internal knots are at indices `p + 1` through `count - 1`
    // inclusive. Index `count` is the start of the end clamp; we
    // never insert at it.
    const n = count - 1;
    for (let i = p + 1; i <= n; i++) {
        if (U[i] !== U[i - 1] && distinct[distinct.length - 1] !== U[i]) {
            distinct.push(U[i]);
        }
    }
    return distinct;
}

