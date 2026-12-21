import { it, expect } from 'vitest';
import { meetDuring } from '../ContactSweep';

// Static triangle-triangle intersection (Möller-style via segment/triangle tests).
function segTri(p: number[], q: number[], T: number[]): boolean {
    const [a, b, c] = [T.slice(0, 3), T.slice(3, 6), T.slice(6, 9)];
    const sub = (x: number[], y: number[]) => x.map((v, i) => v - y[i]);
    const cross = (x: number[], y: number[]) => [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
    const dot = (x: number[], y: number[]) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    const n = cross(sub(b, a), sub(c, a));
    const dp = dot(n, sub(p, a)), dq = dot(n, sub(q, a));
    if (dp * dq > 0) return false;
    if (dp === dq) return false;
    const t = dp / (dp - dq);
    const x = p.map((v, i) => v + t * (q[i] - v));
    const s1 = dot(cross(sub(b, a), sub(x, a)), n), s2 = dot(cross(sub(c, b), sub(x, b)), n), s3 = dot(cross(sub(a, c), sub(x, c)), n);
    return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
}
function triTri(A: number[], B: number[]): boolean {
    for (let i = 0; i < 3; i++) {
        const j = (i + 1) % 3;
        if (segTri(A.slice(i * 3, i * 3 + 3), A.slice(j * 3, j * 3 + 3), B)) return true;
        if (segTri(B.slice(i * 3, i * 3 + 3), B.slice(j * 3, j * 3 + 3), A)) return true;
    }
    return false;
}
it('meetDuring agrees with dense sampling', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    let missed = 0, extra = 0, meets = 0;
    for (let trial = 0; trial < 3000; trial++) {
        const tri = () => Array.from({ length: 9 }, () => rnd() * 2 - 1);
        const a0 = tri(), b0 = tri();
        const da = Array.from({ length: 3 }, () => (rnd() - 0.5) * 2), db = Array.from({ length: 3 }, () => (rnd() - 0.5) * 2);
        // A rigid-ish move plus a little shape change.
        const a1 = a0.map((v, i) => v + da[i % 3] + (rnd() - 0.5) * 0.3), b1 = b0.map((v, i) => v + db[i % 3] + (rnd() - 0.5) * 0.3);
        if (triTri(a0, b0)) continue;
        let dense = false;
        for (let k = 0; k <= 4000 && !dense; k++) {
            const t = k / 4000;
            dense = triTri(a0.map((v, i) => v + t * (a1[i] - v)), b0.map((v, i) => v + t * (b1[i] - v)));
        }
        const exact = meetDuring(Float64Array.from(a0), Float64Array.from(a1), Float64Array.from(b0), Float64Array.from(b1), 1e-9);
        if (dense) meets++;
        if (dense && !exact) missed++;
        if (!dense && exact) extra++;
    }
    console.log('meets', meets, 'missed', missed, 'extra', extra);
    expect(missed).toBe(0);
}, 600000);
