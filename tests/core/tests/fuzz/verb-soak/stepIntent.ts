/**
 * A push checked against what it was asked for: the verb fuzzer's second
 * judge (`secondJudge.ts`) for pushes. The expectation comes from the
 * step's own numbers (the face and the distance it passed) and the solid
 * before the step, never from the code that made the result, so one bug
 * cannot hide in both.
 *
 * A push or pull of a flat face whose neighbors stand square to it is a
 * Boolean with the prism the face sweeps: a pull unites the solid with
 * it, a push subtracts it. The judge builds that prism from the face's own
 * triangles and the distance, and asks point membership of the result
 * (generalized winding number, as for Booleans). When the prism meets
 * nothing but the face (a pull into open space, a push that stays inside
 * the solid) and the mesh holds that one solid, the volume must change by
 * exactly the face's area times the distance. A face whose neighbors
 * lean, or a curved face, is not judged: its walls follow their own
 * surfaces.
 */
import type { Face, HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { findSolidShells } from '../../../../../packages/kernel/src/core/half-edge/DisjointShells';
import { computeFaceSurfaceArea } from '../../../../../packages/kernel/src/core/half-edge/FaceArea';
import { APPROXIMATION_REL, RESOLUTION_REL, UNIT_ZERO } from '../../../../../packages/kernel/src/core/math/tolerances/basis';
import { closedSoup, faceSoup, kernelVolume, membershipBreaks, nearSurface, windingNumber, type Soup } from './secondJudge';

type P3 = [number, number, number];

/** Volumes from a step's numbers agree with the kernel's within this, relative (a curved face's volume is exact, not chorded). */
const SIZE_REL = APPROXIMATION_REL;

const sub = (a: readonly number[], b: readonly number[]): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: readonly number[], b: readonly number[]): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: readonly number[]) => Math.sqrt(dot(a, a));

function tri(s: Soup, i: number): [P3, P3, P3] {
    const o = i * 9;
    return [[s[o], s[o + 1], s[o + 2]], [s[o + 3], s[o + 4], s[o + 5]], [s[o + 6], s[o + 7], s[o + 8]]];
}

/** The signed volume a triangle soup bounds (divergence theorem). */
function soupSignedVolume(s: Soup): number {
    let v = 0;
    for (let i = 0; i < s.length / 9; i++) { const [a, b, c] = tri(s, i); v += dot(a, cross(b, c)) / 6; }
    return v;
}

function boxOfSoup(s: Soup): { lo: P3; hi: P3 } | null {
    if (s.length === 0) return null;
    const lo: P3 = [Infinity, Infinity, Infinity], hi: P3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < s.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], s[i + k]); hi[k] = Math.max(hi[k], s[i + k]); }
    return { lo, hi };
}

const diagonalOf = (b: { lo: P3; hi: P3 }) => len(sub(b.hi, b.lo));

function volumeBreak(what: string, want: number, got: number, rel = SIZE_REL): string[] {
    const tol = rel * Math.max(1, Math.abs(want), Math.abs(got));
    return Math.abs(got - want) > tol ? [`${what}: volume ${got}, its numbers give ${want}`] : [];
}

/**
 * What a push needs from before it: the solid, the prism the face sweeps, and whether that prism meets anything else.
 * @internal
 */
export interface PushBefore {
    a: Soup;
    prism: Soup;
    va: number;
    /** The volume the step's numbers give when the prism meets nothing but the face, else `null`. */
    want: number | null;
    distance: number;
    seed: number;
}

/**
 * The prism a flat face sweeps along its outward normal over `distance`
 * (a pull when positive), as an outward-wound soup. `null` when the face
 * is not flat, bounds no solid, or a neighbor does not stand square to it.
 * @internal
 */
export function pushBefore(mesh: HalfEdgeMesh, face: Face, distance: number, seed: number): PushBefore | null {
    if (!findSolidShells(mesh).solids.some((shell) => shell.has(face.id))) return null;
    const cap = faceSoup(mesh, new Set([face.id]));
    const count = cap.length / 9;
    if (count === 0) return null;
    // The face's normal from its own triangles; every one must agree (a flat face).
    let n: P3 = [0, 0, 0];
    for (let i = 0; i < count; i++) { const [a, b, c] = tri(cap, i); const m = cross(sub(b, a), sub(c, a)); n = [n[0] + m[0], n[1] + m[1], n[2] + m[2]]; }
    const area2 = len(n);
    if (area2 === 0) return null;
    n = [n[0] / area2, n[1] / area2, n[2] / area2];
    for (let i = 0; i < count; i++) {
        const [a, b, c] = tri(cap, i);
        const m = cross(sub(b, a), sub(c, a)), l = len(m);
        if (l > UNIT_ZERO * area2 && dot(m, n) / l < 1 - RESOLUTION_REL) return null;
    }
    // Every neighbor square to the face: each of its triangles' normals lies across the face's.
    const neighbors = new Set<string>();
    for (const h of mesh.getFaceHalfEdges(face, 'all')) { const g = h.twin?.face; if (!g || g === face) return null; neighbors.add(g.id); }
    const walls = faceSoup(mesh, neighbors);
    for (let i = 0; i < walls.length / 9; i++) {
        const [a, b, c] = tri(walls, i);
        const m = cross(sub(b, a), sub(c, a)), l = len(m);
        if (l > UNIT_ZERO * area2 && Math.abs(dot(m, n)) / l > RESOLUTION_REL) return null;
    }
    // The prism: the face, the face moved, and a wall on each boundary edge (an edge one triangle of the face uses).
    // The face's triangles share their corners exactly (one position table), so exact coordinates name a corner.
    const key = (p: readonly number[]) => p.join(',');
    const uses = new Map<string, { from: P3; to: P3; n: number }>();
    for (let i = 0; i < count; i++) {
        const t = tri(cap, i);
        for (let k = 0; k < 3; k++) {
            const from = t[k], to = t[(k + 1) % 3];
            const back = `${key(to)}|${key(from)}`;
            const e = uses.get(back);
            if (e) e.n++;
            else uses.set(`${key(from)}|${key(to)}`, { from, to, n: 1 });
        }
    }
    const d: P3 = [n[0] * distance, n[1] * distance, n[2] * distance];
    const up = (p: P3): P3 => [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
        const [a, b, c] = tri(cap, i);
        out.push(...a, ...c, ...b, ...up(a), ...up(b), ...up(c));
    }
    for (const { from, to, n: used } of uses.values()) {
        if (used !== 1) continue;
        out.push(...from, ...to, ...up(to), ...from, ...up(to), ...up(from));
    }
    let prism: Soup = new Float64Array(out);
    if (soupSignedVolume(prism) < 0) {
        const flipped = new Float64Array(prism);
        for (let i = 0; i < flipped.length; i += 9) for (let k = 0; k < 3; k++) { flipped[i + 3 + k] = prism[i + 6 + k]; flipped[i + 6 + k] = prism[i + 3 + k]; }
        prism = flipped;
    }
    const a = closedSoup(mesh);
    const va = kernelVolume(mesh);
    const swept = computeFaceSurfaceArea(mesh, face) * Math.abs(distance);
    const box = boxOfSoup(new Float64Array([...a, ...prism]))!;
    const band = APPROXIMATION_REL * diagonalOf(box);
    // The prism meets nothing but the face: no corner of the solid strictly inside it, and the moved face wholly out of the solid (a pull) or in it (a push).
    const clear = (() => {
        for (let i = 0; i < a.length; i += 3) {
            const q: P3 = [a[i], a[i + 1], a[i + 2]];
            if (!nearSurface(prism, q, band) && windingNumber(prism, q) > 0.5) return false;
        }
        const mid: P3 = [0, 0, 0];
        for (let i = 0; i < count; i++) { const [x, y, z] = tri(cap, i); for (let k = 0; k < 3; k++) mid[k] += (x[k] + y[k] + z[k]) / (3 * count); }
        const probes: P3[] = [up(mid), [mid[0] + d[0] / 2, mid[1] + d[1] / 2, mid[2] + d[2] / 2]];
        for (let i = 0; i < count; i++) for (const q of tri(cap, i)) probes.push(up(q));
        for (const q of probes) {
            if (nearSurface(a, q, band)) { if (distance > 0) return false; continue; }
            if ((windingNumber(a, q) > 0.5) !== (distance < 0)) return false;
        }
        return true;
    })();
    // Solids that overlap one another count their shared part twice in `va`: the volume is judged only for one solid.
    const alone = findSolidShells(mesh).solids.length === 1;
    return { a, prism, va, want: clear && alone ? va + Math.sign(distance) * swept : null, distance, seed };
}

/**
 * The result of a push against the prism: membership, and the volume when the prism met nothing else.
 * @internal
 */
export function pushBreaks(before: PushBefore, mesh: HalfEdgeMesh): string[] {
    const r = closedSoup(mesh);
    const kind = before.distance > 0 ? 'unite' : 'subtract';
    const out = membershipBreaks(kind, before.a, before.prism, r, { seed: before.seed }).map((m) => m.replace(`${kind} membership`, `${before.distance > 0 ? 'pull' : 'push'} membership (A the solid, B the prism the face sweeps)`));
    if (before.want !== null) out.push(...volumeBreak(`${before.distance > 0 ? 'pull' : 'push'} of ${before.distance} whose prism meets nothing but its face`, before.want, kernelVolume(mesh)));
    return out;
}
