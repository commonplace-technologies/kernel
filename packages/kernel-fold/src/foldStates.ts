/**
 * The states a FOLD file records, read as a sheet's fold sequence: the
 * frames that inherit the sheet's vertices and edges and give either
 * their fold angles or their folded vertex coordinates, and a key frame
 * that is itself a folded state. Plain data, no kernel; `FoldFile.ts`
 * calls these.
 *
 * - A folded frame that gives only coordinates (the common case: Rabbit
 *   Ear, Origami Simulator and the FOLD tools write a crease pattern and
 *   then its folded form) has each crease's fold angle read off the
 *   coordinates: the signed angle between the two faces' normals (each by
 *   Newell's method, from the face's own counter-clockwise order) about
 *   the crease. A crease folded shut (±180°, faces back to back) has no
 *   sign in its coordinates; its mountain or valley assignment gives it.
 * - A key frame that is a folded state, with no crease pattern beside it,
 *   is developed into the plane: a breadth-first search over its faces
 *   (each face turned flat about the edge it shares with a face already
 *   laid out). The file is a sheet when every vertex lands in one place.
 *
 * @module
 */
import { hypot2, hypot3 } from '@commonplace-technologies/kernel/step-support';
import { FOLD_CHECK_DEGREES, FOLD_FILE_PLACE_REL, FOLD_FILE_STATE_REL } from '@commonplace-technologies/kernel/step-support';
import type { FoldDocument, FoldFrame } from './FoldFile';
import { libm } from '@commonplace-technologies/kernel/step-support';

/**
 * Frame `k` of a document (0 the key frame) with what it inherits filled
 * in (`frame_inherit`, recursively up its `frame_parent`s), and the keys
 * the frame gives itself. A parent cycle or a parent that is not a frame
 * stops the inheritance there.
 * @internal
 */
export function resolveFrame(doc: FoldDocument, k: number): { frame: FoldFrame; own: Set<string> } {
    const frames = Array.isArray(doc.file_frames) ? doc.file_frames : [];
    const at = (i: number): FoldFrame | undefined => (i === 0 ? doc : frames[i - 1]);
    const self = at(k) ?? {};
    const own = new Set(Object.keys(self));
    let frame: FoldFrame = { ...self };
    const seen = new Set([k]);
    let child = self;
    while (child.frame_inherit === true && typeof child.frame_parent === 'number' && !seen.has(child.frame_parent)) {
        const parent = at(child.frame_parent);
        if (!parent || typeof parent !== 'object') break;
        seen.add(child.frame_parent);
        frame = { ...parent, ...frame };
        child = parent;
    }
    return { frame, own };
}

const sameList = (a: unknown, b: unknown): boolean =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length
    && a.every((x, i) => (Array.isArray(x) ? sameList(x, b[i]) : x === b[i]));

/**
 * Whether a resolved frame has the sheet's mesh: the same edges, and the
 * same faces when it lists any.
 * @internal
 */
export function sameMesh(frame: FoldFrame, edges: unknown, faces: unknown): boolean {
    if (!sameList(frame.edges_vertices, edges)) return false;
    return frame.faces_vertices === undefined || faces === undefined || sameList(frame.faces_vertices, faces);
}

const isClass = (f: FoldFrame, c: string) => Array.isArray(f.frame_classes) && f.frame_classes.includes(c);

/**
 * Whether the key frame is a folded state rather than a crease pattern:
 * it says so (`foldedForm`), or it is flat and some of its faces are
 * turned over (wound clockwise where others wind counter-clockwise).
 * @internal
 */
export function isFoldedFrame(f: FoldFrame, faces: readonly (readonly number[])[]): boolean {
    if (isClass(f, 'foldedForm')) return true;
    if (isClass(f, 'creasePattern')) return false;
    const coords = f.vertices_coords;
    if (!coords || coords.some((p) => (p[2] ?? 0) !== 0)) return false;
    let up = 0, down = 0;
    for (const face of faces) {
        const a = signedArea(coords, face);
        if (a > 0) up++;
        else if (a < 0) down++;
    }
    return up > 0 && down > 0;
}

function signedArea(coords: readonly (readonly number[])[], face: readonly number[]): number {
    let s = 0;
    for (let k = 0; k < face.length; k++) {
        const p = coords[face[k]], q = coords[face[(k + 1) % face.length]];
        s += p[0] * q[1] - q[0] * p[1];
    }
    return s / 2;
}

type V3 = [number, number, number];
const at3 = (coords: readonly (readonly number[])[], i: number): V3 => [coords[i][0], coords[i][1], coords[i][2] ?? 0];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => { const l = hypot3(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** A face's unit normal by Newell's method, about its own vertex order. */
function newellNormal(coords: readonly (readonly number[])[], face: readonly number[]): V3 {
    const n: V3 = [0, 0, 0];
    for (let k = 0; k < face.length; k++) {
        const p = at3(coords, face[k]), q = at3(coords, face[(k + 1) % face.length]);
        n[0] += (p[1] - q[1]) * (p[2] + q[2]);
        n[1] += (p[2] - q[2]) * (p[0] + q[0]);
        n[2] += (p[0] - q[0]) * (p[1] + q[1]);
    }
    return unit(n);
}

/** Each directed side `a,b` of a face loop, to its face. */
function sidesOf(faces: readonly (readonly number[])[]): Map<string, number> {
    const sides = new Map<string, number>();
    faces.forEach((f, i) => f.forEach((a, k) => sides.set(`${a},${f[(k + 1) % f.length]}`, i)));
    return sides;
}

/**
 * Each edge's fold angle in a folded frame, FOLD's way (degrees, positive
 * a valley), read off the frame's vertex coordinates; null for an edge
 * with a face on one side only. `undefined` when a crease folded shut has
 * no mountain or valley to sign it.
 * @internal
 */
export function anglesFromCoords(
    coords: readonly (readonly number[])[],
    faces: readonly (readonly number[])[],
    edges: readonly (readonly [number, number])[],
    assignment: readonly unknown[],
): (number | null)[] | undefined {
    const sides = sidesOf(faces);
    const normals = faces.map((f) => newellNormal(coords, f));
    const out: (number | null)[] = [];
    for (let i = 0; i < edges.length; i++) {
        const [a, b] = edges[i];
        const left = sides.get(`${a},${b}`), right = sides.get(`${b},${a}`);
        if (left === undefined || right === undefined) { out.push(null); continue; }
        const e = unit(sub(at3(coords, b), at3(coords, a)));
        const nl = normals[left], nr = normals[right];
        // A positive turn about the left face's side a → b takes the right
        // face behind the left one: a mountain, negative in FOLD.
        let degrees = -(libm.atan2(dot(cross(nl, nr), e), dot(nl, nr)) * 180) / Math.PI;
        if (180 - Math.abs(degrees) < FOLD_CHECK_DEGREES) {
            const tag = typeof assignment[i] === 'string' ? (assignment[i] as string).toUpperCase() : '';
            if (tag === 'V') degrees = 180;
            else if (tag === 'M') degrees = -180;
            else return undefined;
        } else if (Math.abs(degrees) < FOLD_CHECK_DEGREES) degrees = 0;
        out.push(degrees);
    }
    return out;
}

/**
 * Whether a frame's coordinates are a folded state of the sheet laid out
 * at `sheet`: every distance between two corners of a face kept to
 * {@link FOLD_FILE_STATE_REL} of the sheet's size (its box's diagonal).
 * @internal
 */
export function keepsFaceShapes(
    sheet: readonly (readonly number[])[],
    frame: readonly (readonly number[])[],
    faces: readonly (readonly number[])[],
): boolean {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of sheet) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[a] ?? 0); hi[a] = Math.max(hi[a], p[a] ?? 0); }
    const band = FOLD_FILE_STATE_REL * hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    const length = (c: readonly (readonly number[])[], i: number, j: number) => { const d = sub(at3(c, i), at3(c, j)); return hypot3(d[0], d[1], d[2]); };
    for (const face of faces) {
        // Each corner once: a corner a loop names again is the same distance (a run of one named n times would be n² pairs).
        const f = [...new Set(face)];
        for (let a = 0; a < f.length; a++) for (let b = a + 1; b < f.length; b++) {
            if (Math.abs(length(sheet, f[a], f[b]) - length(frame, f[a], f[b])) > band) return false;
        }
    }
    return true;
}

/**
 * A folded state's faces developed into the plane: 2D coordinates for
 * every vertex, the first face laid counter-clockwise with its first
 * corner at the origin, each further face (breadth-first across shared
 * sides) turned flat about its side with a face already laid. Null when
 * the faces are not one piece, a face is not flat, or a vertex would land
 * in two places (the faces are not one uncut sheet).
 * @internal
 */
export function developFaces(coords: readonly (readonly number[])[], faces: readonly (readonly number[])[]): number[][] | null {
    if (faces.length === 0) return null;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of coords) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[a] ?? 0); hi[a] = Math.max(hi[a], p[a] ?? 0); }
    const tol = FOLD_FILE_PLACE_REL * Math.max(hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), Number.MIN_VALUE);
    /** A face in its own plane: 2D coordinates about its Newell normal, counter-clockwise. */
    const local = (f: readonly number[]): number[][] | null => {
        const n = newellNormal(coords, f);
        const o = at3(coords, f[0]);
        let u: V3 | null = null;
        for (let k = 1; k < f.length && !u; k++) {
            const d = sub(at3(coords, f[k]), o);
            if (hypot3(d[0], d[1], d[2]) > tol) u = unit(d);
        }
        if (!u) return null;
        const v = cross(n, u);
        const pts = f.map((i) => { const d = sub(at3(coords, i), o); return [dot(d, u!), dot(d, v), dot(d, n)]; });
        return pts.every((p) => Math.abs(p[2]) <= tol) ? pts.map((p) => [p[0], p[1]]) : null;
    };
    const sides = sidesOf(faces);
    const placed: (number[] | undefined)[] = new Array(coords.length);
    const done = new Set<number>();
    const queue = [0];
    const first = local(faces[0]);
    if (!first) return null;
    faces[0].forEach((i, k) => { placed[i] = first[k]; });
    done.add(0);
    while (queue.length) {
        const f = queue.shift()!;
        const loop = faces[f];
        for (let k = 0; k < loop.length; k++) {
            const a = loop[k], b = loop[(k + 1) % loop.length];
            const g = sides.get(`${b},${a}`);
            if (g === undefined || done.has(g)) continue;
            const pts = local(faces[g]);
            if (!pts) return null;
            const ga = faces[g].indexOf(a), gb = faces[g].indexOf(b);
            const pa = placed[a]!, pb = placed[b]!;
            // The rotation and shift taking g's side a, b onto where a, b lie.
            const from = libm.atan2(pts[gb][1] - pts[ga][1], pts[gb][0] - pts[ga][0]);
            const to = libm.atan2(pb[1] - pa[1], pb[0] - pa[0]);
            const c = libm.cos(to - from), s = libm.sin(to - from);
            for (let j = 0; j < faces[g].length; j++) {
                const dx = pts[j][0] - pts[ga][0], dy = pts[j][1] - pts[ga][1];
                const p = [pa[0] + c * dx - s * dy, pa[1] + s * dx + c * dy];
                const was = placed[faces[g][j]];
                if (was && hypot2(was[0] - p[0], was[1] - p[1]) > tol) return null;
                if (!was) placed[faces[g][j]] = p;
            }
            done.add(g);
            queue.push(g);
        }
    }
    if (done.size !== faces.length) return null;
    // Array.from, not map: map skips the holes of a vertex no face names.
    return Array.from(placed, (p) => p ?? [0, 0]);
}

/**
 * The edges of a flat file of edges alone, split where they cross or
 * where one ends on another (as the FOLD tools planarize a drawing of
 * lines), and the vertices that splitting adds. `from[i]` is the file's
 * edge that piece `i` is part of. Points closer than `tol` are one.
 * @internal
 */
export function splitCrossings(
    coords: readonly (readonly number[])[],
    edges: readonly (readonly [number, number])[],
    tol: number,
): { coords: number[][]; edges: [number, number][]; from: number[] } {
    const pts = coords.map((p) => [p[0], p[1]]);
    const pointAt = (x: number, y: number): number => {
        for (let i = 0; i < pts.length; i++) if (hypot2(pts[i][0] - x, pts[i][1] - y) <= tol) return i;
        pts.push([x, y]);
        return pts.length - 1;
    };
    // Along each edge, the parameters where something meets it.
    const cuts: { t: number; v: number }[][] = edges.map(() => []);
    for (let i = 0; i < edges.length; i++) {
        const [a, b] = edges[i];
        const p = pts[a], r = [pts[b][0] - p[0], pts[b][1] - p[1]];
        const lr = hypot2(r[0], r[1]);
        if (lr <= tol) continue;
        for (let j = i + 1; j < edges.length; j++) {
            const [c, d] = edges[j];
            const q = pts[c], s = [pts[d][0] - q[0], pts[d][1] - q[1]];
            const ls = hypot2(s[0], s[1]);
            if (ls <= tol) continue;
            if (Math.max(p[0], pts[b][0]) < Math.min(q[0], pts[d][0]) - tol || Math.max(q[0], pts[d][0]) < Math.min(p[0], pts[b][0]) - tol
                || Math.max(p[1], pts[b][1]) < Math.min(q[1], pts[d][1]) - tol || Math.max(q[1], pts[d][1]) < Math.min(p[1], pts[b][1]) - tol) continue;
            const den = r[0] * s[1] - r[1] * s[0];
            const qp = [q[0] - p[0], q[1] - p[1]];
            if (Math.abs(den) <= (tol / Math.max(lr, ls)) * lr * ls) {
                // Parallel: where they overlap on one line, each end splits the other.
                if (Math.abs(qp[0] * r[1] - qp[1] * r[0]) / lr > tol) continue;
                const inside = (e: number, o: number[], dir: number[], len: number) => {
                    const t = ((pts[e][0] - o[0]) * dir[0] + (pts[e][1] - o[1]) * dir[1]) / (len * len);
                    return t * len > tol && (1 - t) * len > tol ? t : null;
                };
                for (const e of [c, d]) { const t = inside(e, p, r, lr); if (t !== null) cuts[i].push({ t, v: e }); }
                for (const e of [a, b]) { const t = inside(e, q, s, ls); if (t !== null) cuts[j].push({ t, v: e }); }
                continue;
            }
            const t = (qp[0] * s[1] - qp[1] * s[0]) / den;
            const u = (qp[0] * r[1] - qp[1] * r[0]) / den;
            if (t * lr < -tol || (t - 1) * lr > tol || u * ls < -tol || (u - 1) * ls > tol) continue;
            const v = pointAt(p[0] + t * r[0], p[1] + t * r[1]);
            if (v !== a && v !== b) cuts[i].push({ t, v });
            if (v !== c && v !== d) cuts[j].push({ t: u, v });
        }
    }
    const out: [number, number][] = [];
    const from: number[] = [];
    const seen = new Set<string>();
    edges.forEach(([a, b], i) => {
        const chain = [a, ...cuts[i].sort((x, y) => x.t - y.t).map((c) => c.v), b];
        for (let k = 0; k + 1 < chain.length; k++) {
            const [x, y] = [chain[k], chain[k + 1]];
            const key = x < y ? `${x},${y}` : `${y},${x}`;
            if (x === y || seen.has(key)) continue;
            seen.add(key);
            out.push([x, y]);
            from.push(i);
        }
    });
    return { coords: pts, edges: out, from };
}
