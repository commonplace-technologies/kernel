/**
 * What a step was asked for, checked against what it made: the verb
 * fuzzer's second judge (`secondJudge.ts`) for the steps that are not
 * Booleans. Every expectation comes from the step's own numbers (the
 * sizes, radius, angle, distance or plane it passed) and the solid before
 * the step, never from the code that made the result, so one bug cannot
 * hide in both.
 *
 * - A push or pull of a flat face whose neighbors stand square to it is a
 *   Boolean with the prism the face sweeps: a pull unites the solid with
 *   it, a push subtracts it. The judge builds that prism from the face's
 *   own triangles and the distance, and asks point membership of the
 *   result (generalized winding number, as for Booleans). When the prism
 *   meets nothing but the face (a pull into open space, a push that stays
 *   inside the solid) and the mesh holds that one solid, the volume must
 *   change by exactly the face's area times the distance. A face whose
 *   neighbors lean, or a curved face, is not judged: its walls follow
 *   their own surfaces.
 * - A box, cylinder or revolve in a mesh of its own must hold the volume
 *   its numbers give (width × depth × height; the sector's angle × π r² h;
 *   the revolve's angle × (r₁² − r₀²) h / 2 for a rectangle, or Pappus's
 *   centroid theorem for a circle).
 * - A mirror must put the solid where the reflection of its box says: the
 *   box after is the reflected box (in place), or the union of the two
 *   (a copy).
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

function volumeBreak(what: string, want: number, got: number, rel = SIZE_REL, scale = 0): string[] {
    // `scale`: the largest of the numbers `want` was summed from, whose rounding a difference keeps.
    const tol = rel * Math.max(1, Math.abs(want), Math.abs(got), scale);
    return Math.abs(got - want) > tol ? [`${what}: volume ${got}, its numbers give ${want}`] : [];
}

/**
 * A box, cylinder or revolve in a mesh of its own: its volume against the one its numbers give.
 * @internal
 */
export function madeVolumeBreaks(what: string, mesh: HalfEdgeMesh | null, want: number): string[] {
    if (!mesh) return [];
    if (mesh.faces.size === 0) return [`${what} size: the step succeeded and left no faces`];
    return volumeBreak(`${what} size`, want, kernelVolume(mesh));
}

/**
 * The volume a revolve of a rectangle (`x0`..`x1` from the axis, `h` tall)
 * or of the circle inscribed in it makes, over `degrees`: the revolve's
 * angle × (r₁² − r₀²) h / 2, or by Pappus's centroid theorem for the circle.
 * @internal
 */
export function revolveVolume(x0: number, x1: number, h: number, degrees: number, circle: boolean): number {
    const t = (Math.min(Math.abs(degrees), 360) * Math.PI) / 180;
    if (!circle) return (t / 2) * (x1 * x1 - x0 * x0) * h;
    const r = Math.min(x1 - x0, h) / 2;
    return Math.PI * r * r * t * ((x0 + x1) / 2);
}

/**
 * What a mirror needs from before it: the box of the solid it reflects and its corners.
 * @internal
 */
export interface MirrorBefore { box: { lo: P3; hi: P3 }; corners: P3[]; origin: P3; normal: P3; copy: boolean }

/**
 * The box of `mesh`'s solids and the plane it is about to be reflected in.
 * @internal
 */
export function mirrorBefore(mesh: HalfEdgeMesh, origin: P3, normal: P3, copy: boolean): MirrorBefore | null {
    const box = boxOfSoup(closedSoup(mesh));
    if (!box) return null;
    const n = len(normal);
    const corners = [...mesh.vertices.values()].map((v) => [v.position.x, v.position.y, v.position.z] as P3);
    return { box, corners, origin, normal: [normal[0] / n, normal[1] / n, normal[2] / n], copy };
}

/**
 * The solid after a mirror against the reflection of the solid before: its
 * box against the reflected box, and every corner after against the
 * reflected corners (and, for a copy, the corners it kept). A corner before
 * that is off the plane must have its reflection after; one on the plane
 * may be merged away where the copy joins the original.
 * @internal
 */
export function mirrorBreaks(before: MirrorBefore, mesh: HalfEdgeMesh): string[] {
    const after = boxOfSoup(closedSoup(mesh));
    if (!after) return [`mirror ${before.copy ? 'copy' : 'in place'}: the step succeeded and left no solid`];
    return [...mirrorBoxBreaks(before, after), ...mirrorCornerBreaks(before, mesh)].slice(0, 1);
}

function reflect(q: P3, origin: P3, n: P3): P3 {
    const d = dot(sub(q, origin), n);
    return [q[0] - 2 * d * n[0], q[1] - 2 * d * n[1], q[2] - 2 * d * n[2]];
}

function mirrorCornerBreaks(before: MirrorBefore, mesh: HalfEdgeMesh): string[] {
    const { corners, origin, normal: n, box } = before;
    const tol = APPROXIMATION_REL * Math.max(1, diagonalOf(box));
    const reflected = corners.map((q) => reflect(q, origin, n));
    const allowed = before.copy ? [...reflected, ...corners] : reflected;
    const after = [...mesh.vertices.values()].map((v) => [v.position.x, v.position.y, v.position.z] as P3);
    const near = (q: P3, set: P3[]) => set.some((r) => len(sub(q, r)) <= tol);
    const stray = after.find((q) => !near(q, allowed));
    if (stray) return [`mirror ${before.copy ? 'copy' : 'in place'}: a corner at [${stray.map((v) => v.toPrecision(6))}] is no reflection of a corner before`];
    const lost = reflected.find((r, i) => Math.abs(dot(sub(corners[i], origin), n)) > tol && !near(r, after));
    if (lost) return [`mirror ${before.copy ? 'copy' : 'in place'}: no corner at [${lost.map((v) => v.toPrecision(6))}], where a corner before reflects to`];
    return [];
}

function mirrorBoxBreaks(before: MirrorBefore, after: { lo: P3; hi: P3 }): string[] {
    const { box, origin, normal: n } = before;
    const lo: P3 = [Infinity, Infinity, Infinity], hi: P3 = [-Infinity, -Infinity, -Infinity];
    for (const x of [box.lo[0], box.hi[0]]) for (const y of [box.lo[1], box.hi[1]]) for (const z of [box.lo[2], box.hi[2]]) {
        const q = reflect([x, y, z], origin, n);
        for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
    }
    // A reflection in a diagonal plane turns the box: its corners' box is what the reflected solid's box lies within.
    const exact = n.filter((c) => Math.abs(c) > UNIT_ZERO).length === 1;
    if (before.copy) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], box.lo[k]); hi[k] = Math.max(hi[k], box.hi[k]); }
    const tol = APPROXIMATION_REL * Math.max(1, diagonalOf({ lo, hi }));
    for (let k = 0; k < 3; k++) {
        const off = exact ? Math.max(Math.abs(after.lo[k] - lo[k]), Math.abs(after.hi[k] - hi[k])) : Math.max(lo[k] - after.lo[k], after.hi[k] - hi[k]);
        if (off > tol) return [`mirror ${before.copy ? 'copy' : 'in place'}: the solid's box is [${after.lo.map((v) => v.toPrecision(6))}]–[${after.hi.map((v) => v.toPrecision(6))}], the reflection puts it at [${lo.map((v) => v.toPrecision(6))}]–[${hi.map((v) => v.toPrecision(6))}]`];
    }
    return [];
}

/**
 * What a push needs from before it: the solid, the prism the face sweeps, and whether that prism meets anything else.
 * @internal
 */
export interface PushBefore {
    a: Soup;
    /** The other solids of the mesh, where the step cuts only the face's own (a push in or a move): a point in them stays. */
    others: Soup | null;
    prism: Soup;
    va: number;
    /** The volume the step's numbers give when the prism meets nothing but the face and the mesh holds one solid, else `null`. */
    want: number | null;
    /** The larger of the two volumes `want` is summed from. */
    scale: number;
    /** The prism meets nothing but the face. */
    clear: boolean;
    distance: number;
    seed: number;
    /** What the step was: a push, a move of one face (judged only where the prism meets nothing but the face), or a wall on a lone sheet face (always a union). */
    what: 'push' | 'move' | 'wall';
}

/**
 * The prism a flat face sweeps along its outward normal over `distance`
 * (a pull when positive), as an outward-wound soup. `null` when the face
 * is not flat, bounds no solid, or a neighbor does not stand square to it.
 * For a `wall`, the face must instead be a lone sheet face, bounding no
 * solid and meeting no other face: the wall is the prism, added whichever
 * side it is built on.
 * @internal
 */
export function pushBefore(mesh: HalfEdgeMesh, face: Face, distance: number, seed: number, what: PushBefore['what'] = 'push'): PushBefore | null {
    const sheet = what === 'wall';
    if (findSolidShells(mesh).solids.some((shell) => shell.has(face.id)) === sheet) return null;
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
    for (const h of mesh.getFaceHalfEdges(face, 'all')) {
        const g = h.twin?.face;
        if (sheet ? g : !g || g === face) return null;
        if (g) neighbors.add(g.id);
    }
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
            const inward = !sheet && distance < 0;
            if (nearSurface(a, q, band)) { if (!inward) return false; continue; }
            if ((windingNumber(a, q) > 0.5) !== inward) return false;
        }
        return true;
    })();
    // Solids that overlap one another count their shared part twice in `va`: the volume is judged only for one solid.
    const shells = findSolidShells(mesh).solids, solids = shells.length;
    const alone = sheet ? solids <= 1 : solids === 1;
    // A push in (or a move) cuts only the face's own solid: another solid, even one lying on it, is left as it stands.
    const own = !sheet && distance < 0 && solids > 1 ? shells.find((shell) => shell.has(face.id)) : undefined;
    const rest = own ? new Set(shells.filter((shell) => shell !== own).flatMap((shell) => [...shell])) : null;
    return {
        a: own ? faceSoup(mesh, own) : a, others: rest ? faceSoup(mesh, rest) : null, prism, va,
        // A push in that reaches the back within the tolerance lands on it and takes the solid away: never less than nothing.
        want: clear && alone ? Math.max(0, va + (sheet ? 1 : Math.sign(distance)) * swept) : null, scale: Math.max(va, swept), clear, distance, seed, what,
    };
}

/**
 * The result of a push against the prism: membership, and the volume when the prism met nothing else.
 * @internal
 */
export function pushBreaks(before: PushBefore, mesh: HalfEdgeMesh): string[] {
    // A move of a face stretches its neighbors: it is a Boolean with the prism only where the prism meets nothing else.
    if (before.what === 'move' && !before.clear) return [];
    const r = closedSoup(mesh);
    const kind = before.what === 'wall' || before.distance > 0 ? 'unite' : 'subtract';
    const name = before.what === 'push' ? (before.distance > 0 ? 'pull' : 'push') : before.what;
    const out = membershipBreaks(kind, before.a, before.prism, r, { seed: before.seed, ...(before.others && { kept: before.others }) }).map((m) => m.replace(`${kind} membership`, `${name} membership (A the ${before.what === 'wall' ? 'solids beside it' : 'solid'}, B the prism the face sweeps)`));
    if (before.want !== null) out.push(...volumeBreak(`${name} of ${before.distance} whose prism meets nothing but its face`, before.want, kernelVolume(mesh), SIZE_REL, before.scale));
    return out;
}
