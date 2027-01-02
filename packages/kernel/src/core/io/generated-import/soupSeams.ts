/**
 * Closing the seams of an imported triangle soup that lie within the
 * model's linear tolerance.
 *
 * A mesh file's two sides of a seam can be written a little apart: a
 * corner given twice, a hair apart, or a corner of one side lying on an
 * edge of the other (a T-junction). The weld joins points within the
 * source's own precision only, so such a seam is built open, and the part
 * is read as a sheet. Where every point of a side lies within the linear
 * tolerance of the other side, the two are one by the kernel's own measure
 * (ADR-126): the seam is closed. A gap wider than that is left open.
 * @module
 */
import { hypot3 } from '../../math/hypot';
import { pushAll } from '../../lists';

/**
 * Positions (x, y, z in a row) and triangles (three point indices in a row), changed in place.
 * @internal
 */
export interface SeamSoup {
    positions: number[];
    tris: number[];
    triFace: number[];
    triPlane: number[];
}

/** At most this many rounds of joining and splitting: each round closes what the last one opened up. */
const ROUNDS = 16;
/** A soup with more open sides than this is left as it is: the pairwise search is quadratic. */
const MAX_OPEN_SIDES = 4_000;

/**
 * Close the seams of `soup` whose sides lie within `tol` of each other:
 * open corners within `tol` of each other are joined, and an open side is
 * split at an open corner within `tol` of it. Triangles that come to
 * nothing are dropped. Returns how many corners were joined or put on a
 * side.
 * @internal
 */
export function closeSeams(soup: SeamSoup, tol: number): number {
    const doubled = doubledTriangles(soup);
    let changed = 0;
    for (let round = 0; round < ROUNDS; round++) {
        const open = openSides(soup.tris);
        if (open.length === 0 || open.length > MAX_OPEN_SIDES) break;
        const joined = joinOpenCorners(soup, open, tol);
        if (joined > 0) { changed += joined; continue; }
        const split = splitAtOpenCorners(soup, open, tol);
        if (split === 0) break;
        changed += split;
    }
    if (changed > 0) dropDoubled(soup, doubled);
    return changed;
}

/** A triangle's corners as a key, the same whichever way round it is wound. */
const cornerKey = (tris: readonly number[], t: number): string => [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]].sort((x, y) => x - y).join(',');

/** The corner keys of the triangles stated twice, once each way round, each with whether one face states it both times. */
function doubledTriangles(soup: SeamSoup): Map<string, boolean> {
    const tris = soup.tris;
    const wound = new Map<string, { ways: Set<boolean>; faces: Set<number> }>();
    for (let t = 0; t < tris.length / 3; t++) {
        const key = cornerKey(tris, t);
        const [a, b, c] = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]];
        // Which way round, read off the corners in order from the smallest.
        const m = Math.min(a, b, c);
        const next = m === a ? b : m === b ? c : a, prev = m === a ? c : m === b ? a : b;
        const w = wound.get(key) ?? wound.set(key, { ways: new Set(), faces: new Set() }).get(key)!;
        w.ways.add(next < prev);
        w.faces.add(soup.triFace[t]);
    }
    return new Map([...wound].filter(([, w]) => w.ways.size === 2).map(([k, w]) => [k, w.faces.size === 1]));
}

/**
 * Drop each triangle stated twice, once each way round, both times, where closing the seams made it so
 * or one face states it so. An outline that runs out along a line and back over itself (a spike:
 * `0,0 → 3,0 → 2,0 → …`) is triangulated with a sliver over another triangle, or with one triangle
 * both ways round; its seam closed, either is one triangle doubled back on itself, which encloses
 * nothing and bounds nothing. A triangle two faces of the source state so (a sheet written on both
 * sides) is kept: the build reads it once.
 */
function dropDoubled(soup: SeamSoup, before: ReadonlyMap<string, boolean>): void {
    const drop = new Set([...doubledTriangles(soup)].filter(([k, oneFace]) => oneFace || !before.has(k)).map(([k]) => k));
    if (drop.size === 0) return;
    for (let t = 0; t < soup.tris.length / 3; t++) if (drop.has(cornerKey(soup.tris, t))) soup.tris[t * 3 + 1] = soup.tris[t * 3];
    dropEmpty(soup);
}

/** Each open side as [triangle, a, b]: a triangle's side from `a` to `b` that no triangle runs back along. */
function openSides(tris: readonly number[]): [number, number, number][] {
    const sides = new Set<string>();
    for (let t = 0; t < tris.length; t += 3) for (let k = 0; k < 3; k++) sides.add(`${tris[t + k]},${tris[t + (k + 1) % 3]}`);
    const open: [number, number, number][] = [];
    for (let t = 0; t < tris.length; t += 3) {
        for (let k = 0; k < 3; k++) {
            const a = tris[t + k], b = tris[t + (k + 1) % 3];
            if (!sides.has(`${b},${a}`)) open.push([t / 3, a, b]);
        }
    }
    return open;
}

/** Join open corners within `tol` of each other (the lower index kept), dropping triangles that come to nothing. */
function joinOpenCorners(soup: SeamSoup, open: readonly [number, number, number][], tol: number): number {
    const corners = [...new Set(open.flatMap(([, a, b]) => [a, b]))].sort((x, y) => x - y);
    const into = new Map<number, number>();
    const p = soup.positions;
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i];
        if (into.has(a)) continue;
        for (let j = i + 1; j < corners.length; j++) {
            const b = corners[j];
            if (into.has(b)) continue;
            if (hypot3(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]) <= tol) into.set(b, a);
        }
    }
    if (into.size === 0) return 0;
    for (let i = 0; i < soup.tris.length; i++) soup.tris[i] = into.get(soup.tris[i]) ?? soup.tris[i];
    dropEmpty(soup);
    return into.size;
}

/** Split each open side at the open corners within `tol` of it, strictly between its ends. */
function splitAtOpenCorners(soup: SeamSoup, open: readonly [number, number, number][], tol: number): number {
    const corners = [...new Set(open.flatMap(([, a, b]) => [a, b]))];
    const p = soup.positions;
    let split = 0;
    // One side per triangle a round: a triangle split is new triangles, read next round.
    const done = new Set<number>();
    for (const [t, a, b] of open) {
        if (done.has(t)) continue;
        const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
        const dx = p[b * 3] - ax, dy = p[b * 3 + 1] - ay, dz = p[b * 3 + 2] - az;
        const len2 = dx * dx + dy * dy + dz * dz;
        if (len2 <= tol * tol) continue;
        // The corners on this side, in order from `a`.
        const on: [number, number][] = [];
        for (const c of corners) {
            if (c === a || c === b) continue;
            const s = ((p[c * 3] - ax) * dx + (p[c * 3 + 1] - ay) * dy + (p[c * 3 + 2] - az) * dz) / len2;
            const along = s * Math.sqrt(len2);
            if (along <= tol || along >= Math.sqrt(len2) - tol) continue;
            const off = hypot3(ax + s * dx - p[c * 3], ay + s * dy - p[c * 3 + 1], az + s * dz - p[c * 3 + 2]);
            if (off <= tol) on.push([s, c]);
        }
        if (on.length === 0) continue;
        on.sort((x, y) => x[0] - y[0]);
        fanSplit(soup, t, a, b, on.map(([, c]) => c));
        done.add(t);
        split += on.length;
    }
    return split;
}

/** Replace triangle `t` (with side `a`→`b`) by a fan from its third corner through `a`, `mids…`, `b`. */
function fanSplit(soup: SeamSoup, t: number, a: number, b: number, mids: readonly number[]): void {
    const tri = [soup.tris[t * 3], soup.tris[t * 3 + 1], soup.tris[t * 3 + 2]];
    const k = tri.indexOf(a);
    const c = tri[(k + 2) % 3];
    const chain = [a, ...mids, b];
    const face = soup.triFace[t];
    const plane = soup.triPlane.slice(t * 4, t * 4 + 4);
    soup.tris[t * 3] = chain[0]; soup.tris[t * 3 + 1] = chain[1]; soup.tris[t * 3 + 2] = c;
    for (let i = 1; i + 1 < chain.length; i++) {
        soup.tris.push(chain[i], chain[i + 1], c);
        soup.triFace.push(face);
        pushAll(soup.triPlane, plane);
    }
}

/** Drop the triangles with a corner twice. */
function dropEmpty(soup: SeamSoup): void {
    let w = 0;
    for (let t = 0; t < soup.tris.length / 3; t++) {
        const a = soup.tris[t * 3], b = soup.tris[t * 3 + 1], c = soup.tris[t * 3 + 2];
        if (a === b || b === c || c === a) continue;
        soup.tris[w * 3] = a; soup.tris[w * 3 + 1] = b; soup.tris[w * 3 + 2] = c;
        soup.triFace[w] = soup.triFace[t];
        for (let i = 0; i < 4; i++) soup.triPlane[w * 4 + i] = soup.triPlane[t * 4 + i];
        w++;
    }
    soup.tris.length = w * 3;
    soup.triFace.length = w;
    soup.triPlane.length = w * 4;
}
