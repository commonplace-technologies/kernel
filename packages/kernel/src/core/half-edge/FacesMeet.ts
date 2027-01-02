/**
 * Validator rule 45: two faces of one shell that share no edge do not
 * pass through each other. A Boolean, an imprint or a push can leave two
 * faces crossing where no edge holds the crossing, and every other rule
 * reads one face, one loop or one ring at a time, so the mesh validates.
 * The search follows the checker springrep describes in its design notes
 * (MIT OR Apache-2.0): every pair of faces whose boxes meet is read.
 *
 * A touch is not reported. Two faces may touch at a point or along a line
 * with no edge of one at the other (#648: the touch is kept and never
 * shared, each side keeping its own surface, as at a point, ADR-110).
 * Shells may pass through each other (ADR-034 row 4), so only faces of
 * one shell are read against each other: faces joined across edges that
 * two faces use, no more. A sheet standing on an edge (a fin, a skin
 * joined to a solid) is a shell of its own, and so is each of two solids
 * that a drawn sheet joins.
 *
 * A crossing is a triangle of one face's fill passing through one of the
 * other's (Möller's plane-span test, `SurfaceSelfCrossing.trianglesCross`)
 * deeper than the model's linear tolerance and the two triangles' chord
 * sag together: shallower, the two are one place, and a chord cutting
 * under a curved surface never reads as a crossing. The sag is read on
 * the face's own surface (`distanceToRailSurface`), first on a stride
 * through the face, then at the two triangles found; a face whose surface
 * cannot be read is left out, so the rule never reports a crossing it
 * cannot measure.
 * Where either face's fill sags off its surface, triangles at a corner of both faces (a
 * vertex they share, or two of theirs within the model's linear
 * tolerance: a solid pinched at a corner) are not read: there a curved
 * face's chord can cross the other face's plane where the surface does
 * not (OCCT ZG4, B less A). Two faces whose fills lie on them (flat faces)
 * are read there too: a crossing that starts at a corner they share is a
 * crossing.
 *
 * Opt-in (`validateMesh`'s `checkFacesMeet`).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { faceFillTriangles } from './FaceFillTriangles';
import { distanceToRailSurface } from './RailSurfaceDistance';
import { trianglesCross } from './SurfaceSelfCrossing';
import { vertexTolerance } from './TouchBand';
import { LINEAR_REL, relativeCoincidenceTolerance, scaleFor } from '../math/ScaleRelativeTolerance';
import { registerFacesMeetImpl, type FacesMeetImpl, type FacesFilled, type FacesMet } from './FacesMeetCore';

/** Where a triangle's sag is read: its centroid and its sides' midpoints, as barycentric weights. */
const SAG_SAMPLES = [[1 / 3, 1 / 3, 1 / 3], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]] as const;

/** At most this many triangles of a face are read for its sag. */
const SAG_TRIANGLES = 32;

interface FaceRead {
    face: Face;
    /** Nine numbers a triangle. */
    tris: Float64Array;
    /** The farthest the fill was read off the face's surface. */
    sag: number;
    lo: Vector3;
    hi: Vector3;
    edges: Set<HalfEdge>;
    vertices: Set<Vertex>;
}

function boundary(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    try {
        return mesh.getFaceHalfEdges(face, 'all');
    } catch {
        return [];
    }
}

/**
 * How far the triangle at `i` of `tris` strays from `face`'s surface, read
 * at its centroid and its sides' midpoints, where a chord strays farthest
 * (0 on a flat face; `null` where the surface cannot be read).
 */
function triangleSag(mesh: HalfEdgeMesh, face: Face, tris: Float64Array, i: number): number | null {
    if (face.surface.kind === 'planar') return 0;
    let sag = 0;
    for (const w of SAG_SAMPLES) {
        const d = distanceToRailSurface(mesh, face, new Vector3(
            w[0] * tris[i] + w[1] * tris[i + 3] + w[2] * tris[i + 6],
            w[0] * tris[i + 1] + w[1] * tris[i + 4] + w[2] * tris[i + 7],
            w[0] * tris[i + 2] + w[1] * tris[i + 5] + w[2] * tris[i + 8]));
        if (d === null) return null;
        sag = Math.max(sag, d);
    }
    return sag;
}

const strayAt = (mesh: HalfEdgeMesh, face: Face, point: Vector3): number | null => (face.surface.kind === 'planar' ? 0 : distanceToRailSurface(mesh, face, point));

function readFace(mesh: HalfEdgeMesh, face: Face): FaceRead | null {
    const fill = faceFillTriangles(mesh, face);
    if (!fill || fill.length < 9) return null;
    const tris = Float64Array.from(fill);
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (let i = 0; i + 3 <= tris.length; i += 3) {
        lo.set(Math.min(lo.x, tris[i]), Math.min(lo.y, tris[i + 1]), Math.min(lo.z, tris[i + 2]));
        hi.set(Math.max(hi.x, tris[i]), Math.max(hi.y, tris[i + 1]), Math.max(hi.z, tris[i + 2]));
    }
    let sag = 0;
    if (face.surface.kind !== 'planar') {
        // A stride through the triangles: the fill's sag is the same order everywhere on a face.
        const stride = 9 * Math.max(1, Math.ceil(tris.length / 9 / SAG_TRIANGLES));
        for (let i = 0; i + 9 <= tris.length; i += stride) {
            const d = triangleSag(mesh, face, tris, i);
            if (d === null) return null;
            sag = Math.max(sag, d);
        }
    }
    const halves = boundary(mesh, face);
    const edges = new Set<HalfEdge>();
    const vertices = new Set<Vertex>();
    for (const h of halves) {
        edges.add(h);
        if (h.twin) edges.add(h.twin);
        vertices.add(h.vertex);
    }
    return { face, tris, sag, lo, hi, edges, vertices };
}

function overlaps(f: FaceRead, g: FaceRead, pad: number): boolean {
    return f.lo.x - pad <= g.hi.x && g.lo.x - pad <= f.hi.x
        && f.lo.y - pad <= g.hi.y && g.lo.y - pad <= f.hi.y
        && f.lo.z - pad <= g.hi.z && g.lo.z - pad <= f.hi.z;
}

/** Whether the triangle at `at` of `P` has a corner within `reach` of one of `corners`. */
function nearCorner(P: Float64Array, at: number, corners: readonly Vertex[], reach: number): boolean {
    for (let c = 0; c < 3; c++) {
        const x = P[at + 3 * c], y = P[at + 3 * c + 1], z = P[at + 3 * c + 2];
        for (const v of corners) if (Math.abs(v.position.x - x) <= reach && Math.abs(v.position.y - y) <= reach && Math.abs(v.position.z - z) <= reach) return true;
    }
    return false;
}

/** The triangles of `r` (offsets into its fill) inside the box of `box`, widened by `depth`. */
function trianglesWithin(r: FaceRead, box: FaceRead, depth: number): number[] {
    const out: number[] = [];
    for (let i = 0; i + 9 <= r.tris.length; i += 9) {
        let ok = true;
        for (let k = 0; k < 3 && ok; k++) {
            const lo = Math.min(r.tris[i + k], r.tris[i + 3 + k], r.tris[i + 6 + k]), hi = Math.max(r.tris[i + k], r.tris[i + 3 + k], r.tris[i + 6 + k]);
            ok = hi >= box.lo.getComponent(k) - depth && lo <= box.hi.getComponent(k) + depth;
        }
        if (ok) out.push(i);
    }
    return out;
}

/**
 * Whether the two triangles in `P` still pass through each other with the
 * first moved `shift` either way along either one's normal: what their
 * fills may stray off the faces. Where two triangles meet at a grazing
 * angle, a stray much smaller than their overlap along the crossing line
 * explains it: a round face's chord passing under the corner of a box
 * cut's two walls, a corner that lies inside the round surface (ABC part
 * 00067941).
 * @internal
 */
export function holdsShifted(P: Float64Array, shift: number, band: number): boolean {
    const S = new Float64Array(18);
    for (const at of [0, 9]) {
        const ux = P[at + 3] - P[at], uy = P[at + 4] - P[at + 1], uz = P[at + 5] - P[at + 2];
        const vx = P[at + 6] - P[at], vy = P[at + 7] - P[at + 1], vz = P[at + 8] - P[at + 2];
        const n = new Vector3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
        if (!(n.length() > 0)) continue;
        n.normalize();
        for (const sign of [1, -1]) {
            S.set(P);
            for (let k = 0; k < 9; k += 3) {
                S[k] += sign * shift * n.x;
                S[k + 1] += sign * shift * n.y;
                S[k + 2] += sign * shift * n.z;
            }
            if (!trianglesCross(S, 0, 1, band)) return false;
        }
    }
    return true;
}

/**
 * Whether a triangle of `f` passes through one of `g` deeper than `depth`
 * and the two triangles' sag,
 * leaving out, where either face's fill sags off it, triangles with a corner within
 * `reach` of `corners` (OCCT ZG4, B less A: a cylinder wall meeting a flat
 * face at one corner, its chord across the face's plane for 3e-3 where the
 * wall rises off it).
 */
function crosses(mesh: HalfEdgeMesh, f: FaceRead, g: FaceRead, depth: number, corners: readonly Vertex[], reach: number): boolean {
    const pad = depth + f.sag + g.sag;
    const P = new Float64Array(18);
    // The triangles near a corner of both are not read, where a face's fill
    // sags off its surface: dropped once, not per pair. Two flat faces'
    // triangles (planar, or ruled with straight sides) lie on their faces,
    // so a crossing that starts at the corner is read (a touch there spans
    // nothing along the line).
    const curved = f.sag > depth || g.sag > depth;
    const away = (r: FaceRead, at: number[], o: number): number[] => (!curved ? at : at.filter((i) => {
        P.set(r.tris.subarray(i, i + 9), o);
        return !nearCorner(P, o, corners, reach);
    }));
    const fs = away(f, trianglesWithin(f, g, depth), 0);
    // `g`'s triangles by their least x: a triangle of `f` reads only those
    // whose x span meets its own (two large fills would read every pair).
    const gs = away(g, trianglesWithin(g, f, depth), 9);
    const gLo = new Float64Array(gs.length), gHi = new Float64Array(gs.length);
    const span = (tris: Float64Array, i: number, k: number): [number, number] => {
        const a = tris[i + k], b = tris[i + 3 + k], c = tris[i + 6 + k];
        return [Math.min(a, b, c), Math.max(a, b, c)];
    };
    gs.sort((a, b) => span(g.tris, a, 0)[0] - span(g.tris, b, 0)[0]);
    let widest = 0;
    gs.forEach((j, n) => {
        [gLo[n], gHi[n]] = span(g.tris, j, 0);
        widest = Math.max(widest, gHi[n] - gLo[n]);
    });
    for (const i of fs) {
        const [x0, x1] = span(f.tris, i, 0);
        const [y0, y1] = span(f.tris, i, 1);
        const [z0, z1] = span(f.tris, i, 2);
        // The first of `g`'s triangles whose least x may reach this one's.
        let lo = 0, hi = gs.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (gLo[mid] < x0 - pad - widest) lo = mid + 1;
            else hi = mid;
        }
        P.set(f.tris.subarray(i, i + 9), 0);
        for (let n = lo; n < gs.length && gLo[n] <= x1 + pad; n++) {
            if (gHi[n] < x0 - pad) continue;
            const j = gs[n];
            const [v0, v1] = span(g.tris, j, 1);
            if (v1 < y0 - pad || v0 > y1 + pad) continue;
            const [w0, w1] = span(g.tris, j, 2);
            if (w1 < z0 - pad || w0 > z1 + pad) continue;
            P.set(g.tris.subarray(j, j + 9), 9);
            if (!trianglesCross(P, 0, 1, pad)) continue;
            // A face's sag is read on a stride: held again at these two triangles' own.
            const sf = triangleSag(mesh, f.face, f.tris, i), sg = triangleSag(mesh, g.face, g.tris, j);
            if (sf !== null && sg !== null && trianglesCross(P, 0, 1, depth + sf + sg) && holdsShifted(P, depth + sf + sg, depth)) return true;
        }
    }
    return false;
}

/**
 * Rule 45: every pair of faces of one shell of `mesh` that share no edge
 * and pass through each other, one message each. `faces`: only pairs of
 * these faces are read (a push reads the faces near what it swept).
 * `met`, when given, gets each face of a crossing ({@link FacesMet}), and `fills` the fill of each face read.
 * @internal
 */
export function checkFacesMeet(mesh: HalfEdgeMesh, opts: { band?: number; faces?: ReadonlySet<string>; met?: FacesMet; fills?: FacesFilled } = {}): string[] {
    return crossingPairs(mesh, opts).map(([f, g]) => `Faces ${f} and ${g}: share no edge and pass through each other (rule 45)`);
}

/**
 * Whether two faces of `mesh` pass through each other that did not in
 * `start`, the mesh the edit began from (read only where `mesh` has a
 * crossing at all). A mesh read from a file may run through itself far from
 * the edit; that is not the edit's doing. A pair is known by its face ids,
 * or, where the edit cut a crossing face in pieces, by the faces its pieces
 * lie in (a scan that ran through itself beside the pushed face, Thingi10K
 * 338196). `faces`: only pairs of these faces are read.
 * @internal
 */
export function crossesAnew(mesh: HalfEdgeMesh, start: () => HalfEdgeMesh, faces?: ReadonlySet<string>): boolean {
    const fills: FacesFilled = new Map(), startFills: FacesFilled = new Map();
    const now = crossingPairs(mesh, { faces, fills });
    if (now.length === 0) return false;
    const key = ([f, g]: readonly [string, string]) => (f < g ? `${f}|${g}` : `${g}|${f}`);
    const from = start();
    const before = crossingPairs(from, { faces, fills: startFills });
    const had = new Set(before.map(key));
    const fresh = now.filter((pair) => !had.has(key(pair)));
    if (fresh.length === 0 || before.length === 0) return fresh.length > 0;
    const tol = LINEAR_REL * scaleFor([...from.vertices.values()].map((v) => v.position));
    // A face the start had under the same id is that face; another is a piece of whichever face it lies in.
    const of = (id: string, was: string): boolean => id === was || (!from.faces.has(id) && liesIn(fills.get(id), startFills.get(was), tol));
    return fresh.some(([f, g]) => !before.some(([h, k]) => (of(f, h) && of(g, k)) || (of(f, k) && of(g, h))));
}

/** Whether every triangle of `piece` lies in the fill `whole`: its corners and its middle within `tol` of a triangle there. */
function liesIn(piece: ArrayLike<number> | undefined, whole: ArrayLike<number> | undefined, tol: number): boolean {
    if (!piece || !whole) return false;
    const at = (t: ArrayLike<number>, i: number) => new Vector3(t[i], t[i + 1], t[i + 2]);
    const inWhole = (p: Vector3): boolean => {
        for (let i = 0; i + 9 <= whole.length; i += 9) {
            const c = [at(whole, i), at(whole, i + 3), at(whole, i + 6)];
            const n = c[1].clone().sub(c[0]).cross(c[2].clone().sub(c[0]));
            if (!(n.length() > 0)) continue;
            n.normalize();
            if (Math.abs(p.clone().sub(c[0]).dot(n)) > tol) continue;
            // Left of each side, seen down the normal.
            if (c.every((a, k) => n.clone().cross(c[(k + 1) % 3].clone().sub(a).normalize()).dot(p.clone().sub(a)) >= -tol)) return true;
        }
        return false;
    };
    for (let i = 0; i + 9 <= piece.length; i += 9) {
        const [a, b, c] = [at(piece, i), at(piece, i + 3), at(piece, i + 6)];
        if (![a, b, c, a.clone().add(b).add(c).divideScalar(3)].every(inWhole)) return false;
    }
    return true;
}

/** The ids of each pair of faces {@link checkFacesMeet} names. */
function crossingPairs(mesh: HalfEdgeMesh, opts: { band?: number; faces?: ReadonlySet<string>; met?: FacesMet; fills?: FacesFilled }): [string, string][] {
    const positions = [...mesh.vertices.values()].map((v) => v.position);
    if (positions.length === 0) return [];
    // A loop, not a spread: a spread over every vertex overflows the call stack on a large model.
    let magnitude = 0;
    for (const p of positions) magnitude = Math.max(magnitude, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
    const scale = scaleFor(positions);
    const band = opts.band ?? relativeCoincidenceTolerance(scale, magnitude);
    // Two corners within the model's linear tolerance are one (the weld a Boolean reads its operands at).
    const corner = Math.max(band, LINEAR_REL * scale);
    const reads: FaceRead[] = [];
    for (const face of mesh.faces.values()) {
        if (opts.faces && !opts.faces.has(face.id)) continue;
        // A face whose fill or surface cannot be read is left out (a NURBS
        // face of a degree the decomposition refuses throws there).
        let r: FaceRead | null = null;
        try {
            r = readFace(mesh, face);
        } catch {
            r = null;
        }
        if (!r) continue;
        reads.push(r);
        opts.fills?.set(face.id, r.tris);
    }
    // Shells: faces joined across edges that two faces use, no more. A
    // sheet standing on an edge (a fin, a skin joined to a solid) is a
    // shell of its own, as are two solids a drawn sheet joins: shells may
    // pass through each other (ADR-034 row 4). Read the first time a pair
    // needs it: most pairs a push reads share an edge or stand apart, and
    // the read walks every half-edge of the model (https://github.com/commonplace-technologies/kernel/issues/1175).
    let parent: Map<Face, Face> | null = null;
    const find = (f: Face): Face => {
        const p = parent!;
        let r = f;
        while (p.get(r) !== undefined && p.get(r) !== r) r = p.get(r)!;
        p.set(f, r);
        return r;
    };
    const readShells = (): void => {
        parent = new Map<Face, Face>();
        const uses = new Map<string, Face[]>();
        for (const h of mesh.halfEdges.values()) {
            if (!h.face || !h.twin) continue;
            const a = h.vertex.id, b = h.twin.vertex.id;
            const key = a < b ? `${a}|${b}` : `${b}|${a}`;
            const list = uses.get(key);
            if (list) list.push(h.face);
            else uses.set(key, [h.face]);
        }
        for (const list of uses.values()) {
            if (list.length !== 2) continue;
            const a = find(list[0]), b = find(list[1]);
            if (a !== b) parent.set(a, b);
        }
    };
    const sameShell = (f: FaceRead, g: FaceRead): boolean => {
        if (parent === null) readShells();
        return find(f.face) === find(g.face);
    };
    reads.sort((x, y) => x.lo.x - y.lo.x);
    const pairs: [string, string][] = [];
    for (let i = 0; i < reads.length; i++) {
        const f = reads[i];
        for (let j = i + 1; j < reads.length; j++) {
            const g = reads[j];
            const pad = corner + f.sag + g.sag;
            if (g.lo.x - pad > f.hi.x) break;
            if (!overlaps(f, g, pad)) continue;
            if ([...f.edges].some((h) => g.edges.has(h))) continue;
            if (!sameShell(f, g)) continue;
            // A corner of both: a vertex they share, or two at one point.
            const shared = [...f.vertices].filter((v) => g.vertices.has(v)
                || [...g.vertices].some((w) => w.position.distanceTo(v.position) <= corner + vertexTolerance(v) + vertexTolerance(w)));
            if (!crosses(mesh, f, g, corner, shared, corner)) continue;
            pairs.push([f.face.id, g.face.id]);
            if (opts.met) for (const [r, o] of [[f, g], [g, f]]) {
                const reached = Math.max(opts.met.get(r.face.id)?.reached ?? 0, trianglesWithin(r, o, corner).length);
                opts.met.set(r.face.id, { read: r.tris.length / 9, reached });
            }
        }
    }
    return pairs;
}

/**
 * Rule 45's reading, for `FacesMeetCore`.
 * @internal
 */
export const FACES_MEET_IMPL: FacesMeetImpl = { checkFacesMeet, crossesAnew, strayAt };

registerFacesMeetImpl(FACES_MEET_IMPL);
