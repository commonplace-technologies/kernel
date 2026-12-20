/**
 * Validator rule 45: two faces of a mesh that share no edge do not meet.
 * A Boolean, an imprint or a push can leave two faces touching or passing
 * through each other where no edge holds the contact (a corner edge left
 * a hair from a wall it shares no edge with), and every other rule reads
 * one face, one loop or one ring at a time, so the mesh validates. The
 * rule follows the checker springrep describes in its design notes (MIT OR
 * Apache-2.0): every pair of faces whose boxes meet is searched, and a
 * contact no edge or vertex of both holds is reported.
 *
 * Two shells placed on each other are valid and separate (ADR-034 row 4),
 * so only faces of one connected component (vertices joined by edges)
 * are read against each other, as rule 36 reads.
 *
 * Two readings, on each pair of faces with no edge in common:
 *
 * - **Touch.** A point of an edge of one face, sampled along the edge,
 *   lies within the band of the other face's surface and inside its
 *   region, away from every vertex the two faces share. The distance to
 *   a curved surface is the surface's own (`distanceToRailSurface`); the
 *   region is read on the face's triangulation. A corner of both faces
 *   (a vertex they share, or two of theirs at one point: a solid pinched
 *   at a corner, ADR-110 ruling 5) holds the contact there; two corners
 *   within the model's linear tolerance (`LINEAR_REL` of its size) are one.
 * - **Crossing.** A triangle of one face's triangulation passes through
 *   a triangle of the other's (Möller's plane-span test,
 *   `SurfaceSelfCrossing.trianglesCross`), deeper than the band and the
 *   two triangulations' chord sag together, so a chord cutting under a
 *   curved surface never reads as a crossing.
 *
 * The band is the weld band (`relativeCoincidenceTolerance`, as rule 36
 * reads), widened at a tolerant edge or vertex by its tolerance (ADR-126
 * D4). A face whose surface cannot be read (a kind `distanceToRailSurface`
 * does not invert, or its grid code not loaded) is left out: the rule
 * never reports a contact it cannot measure.
 *
 * Opt-in (`validateMesh`'s `checkFacesMeet`): it reads every face pair
 * whose boxes meet, so its cost is measured on the corpus before it runs
 * by default.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { faceFillTriangles } from './FaceFillTriangles';
import { distanceToRailSurface } from './RailSurfaceDistance';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { trianglesCross } from './SurfaceSelfCrossing';
import { edgeTolerance, vertexTolerance } from './TouchBand';
import { LINEAR_REL, relativeCoincidenceTolerance, scaleFor } from '../math/ScaleRelativeTolerance';
import { registerFacesMeetImpl, type FacesMeetImpl } from './FacesMeetCore';

/** Where a triangle's sag is read: its centroid and its sides' midpoints, as barycentric weights. */
const SAG_SAMPLES = [[1 / 3, 1 / 3, 1 / 3], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]] as const;

/** At most this many triangles of a face are read for its sag. */
const SAG_TRIANGLES = 32;

/** Samples read along each edge, ends included. */
const EDGE_SAMPLES = 9;

interface FaceRead {
    face: Face;
    /** Nine numbers a triangle. */
    tris: Float64Array;
    /** The farthest a triangle's centroid lies off the face's surface. */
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

/** Distance from `p` to `face`'s surface: its plane, or its curved surface's own; `null` when it cannot be read. */
function surfaceDistance(mesh: HalfEdgeMesh, face: Face, tris: Float64Array, p: Vector3): number | null {
    if (face.surface.kind !== 'planar') return distanceToRailSurface(mesh, face, p);
    // The plane of the largest triangle.
    let best = -1, n = new Vector3(), o = new Vector3();
    for (let i = 0; i + 9 <= tris.length; i += 9) {
        const a = new Vector3(tris[i], tris[i + 1], tris[i + 2]);
        const c = new Vector3(tris[i + 3] - a.x, tris[i + 4] - a.y, tris[i + 5] - a.z)
            .cross(new Vector3(tris[i + 6] - a.x, tris[i + 7] - a.y, tris[i + 8] - a.z));
        const area = c.length();
        if (area > best) { best = area; n = c.multiplyScalar(1 / area); o = a; }
    }
    return best > 0 ? Math.abs(n.dot(p.clone().sub(o))) : null;
}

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
        // Read at each triangle's centroid and its sides' midpoints, where a chord strays farthest.
        const at = (i: number, w: readonly number[]) => new Vector3(
            w[0] * tris[i] + w[1] * tris[i + 3] + w[2] * tris[i + 6],
            w[0] * tris[i + 1] + w[1] * tris[i + 4] + w[2] * tris[i + 7],
            w[0] * tris[i + 2] + w[1] * tris[i + 5] + w[2] * tris[i + 8]);
        // A stride through the triangles: the fill's sag is the same order everywhere on a face.
        const stride = 9 * Math.max(1, Math.ceil(tris.length / 9 / SAG_TRIANGLES));
        for (let i = 0; i + 9 <= tris.length; i += stride) {
            for (const w of SAG_SAMPLES) {
                const d = distanceToRailSurface(mesh, face, at(i, w));
                if (d === null) return null;
                sag = Math.max(sag, d);
            }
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

/** Distance from `p` to triangle `i` of `P` (Ericson, closest point on a triangle). */
function triangleDistance(P: Float64Array, i: number, p: Vector3): number {
    const a = new Vector3(P[i], P[i + 1], P[i + 2]), b = new Vector3(P[i + 3], P[i + 4], P[i + 5]), c = new Vector3(P[i + 6], P[i + 7], P[i + 8]);
    const ab = b.clone().sub(a), ac = c.clone().sub(a), ap = p.clone().sub(a);
    const d1 = ab.dot(ap), d2 = ac.dot(ap);
    if (d1 <= 0 && d2 <= 0) return p.distanceTo(a);
    const bp = p.clone().sub(b), d3 = ab.dot(bp), d4 = ac.dot(bp);
    if (d3 >= 0 && d4 <= d3) return p.distanceTo(b);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return p.distanceTo(a.clone().addScaledVector(ab, d1 / (d1 - d3)));
    const cp = p.clone().sub(c), d5 = ab.dot(cp), d6 = ac.dot(cp);
    if (d6 >= 0 && d5 <= d6) return p.distanceTo(c);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return p.distanceTo(a.clone().addScaledVector(ac, d2 / (d2 - d6)));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return p.distanceTo(b.clone().addScaledVector(c.clone().sub(b), (d4 - d3) / (d4 - d3 + d5 - d6)));
    const denom = 1 / (va + vb + vc);
    return p.distanceTo(a.clone().addScaledVector(ab, vb * denom).addScaledVector(ac, vc * denom));
}

function overlaps(f: FaceRead, g: FaceRead, pad: number): boolean {
    return f.lo.x - pad <= g.hi.x && g.lo.x - pad <= f.hi.x
        && f.lo.y - pad <= g.hi.y && g.lo.y - pad <= f.hi.y
        && f.lo.z - pad <= g.hi.z && g.lo.z - pad <= f.hi.z;
}

/** A point of an edge of `f` touching `g` away from their shared vertices, or `null`. */
function touch(mesh: HalfEdgeMesh, f: FaceRead, g: FaceRead, shared: readonly Vertex[], band: number, corner: number): Vector3 | null {
    const seen = new Set<HalfEdge>();
    for (const h of f.edges) {
        if (seen.has(h) || !h.twin || g.edges.has(h)) continue;
        seen.add(h); seen.add(h.twin);
        const reach = band + edgeTolerance(h) + Math.max(vertexTolerance(h.vertex), vertexTolerance(h.twin.vertex));
        for (const p of sampleHalfEdgeUniform(h, EDGE_SAMPLES, mesh)) {
            if (p.x < g.lo.x - reach || p.x > g.hi.x + reach || p.y < g.lo.y - reach || p.y > g.hi.y + reach || p.z < g.lo.z - reach || p.z > g.hi.z + reach) continue;
            if (shared.some((v) => p.distanceTo(v.position) <= corner + reach + vertexTolerance(v))) continue;
            const d = surfaceDistance(mesh, g.face, g.tris, p);
            if (d === null || d > reach) continue;
            let inside = false;
            for (let i = 0; i + 9 <= g.tris.length && !inside; i += 9) inside = triangleDistance(g.tris, i, p) <= reach + g.sag;
            if (inside) return p;
        }
    }
    return null;
}

/** Whether the triangle at `at` of `P` has a corner within `reach` of one of `corners`. */
function nearCorner(P: Float64Array, at: number, corners: readonly Vertex[], reach: number): boolean {
    for (let c = 0; c < 3; c++) {
        const x = P[at + 3 * c], y = P[at + 3 * c + 1], z = P[at + 3 * c + 2];
        for (const v of corners) if (Math.abs(v.position.x - x) <= reach && Math.abs(v.position.y - y) <= reach && Math.abs(v.position.z - z) <= reach) return true;
    }
    return false;
}

/**
 * Whether a triangle of `f` passes through one of `g` deeper than `depth`.
 * A pair with a corner at a corner of both faces is not read: there the
 * chords leave the surfaces at an angle, and a chord of a curved face
 * leaving the shared corner can cross the other face's plane where the
 * surface does not (OCCT ZG4, B less A: a cylinder wall meeting a flat
 * face at one corner, its chord across the face's plane for 3e-3 where
 * the wall rises off it from the corner).
 */
function crosses(f: FaceRead, g: FaceRead, depth: number, corners: readonly Vertex[], reach: number): boolean {
    // Only the triangles of each inside the other face's box.
    const within = (r: FaceRead, box: FaceRead): number[] => {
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
    };
    const fs = within(f, g), gs = within(g, f);
    const P = new Float64Array(18);
    for (const i of fs) {
        P.set(f.tris.subarray(i, i + 9), 0);
        if (nearCorner(P, 0, corners, reach)) continue;
        for (const j of gs) {
            P.set(g.tris.subarray(j, j + 9), 9);
            if (nearCorner(P, 9, corners, reach)) continue;
            if (trianglesCross(P, 0, 1, depth)) return true;
        }
    }
    return false;
}

/**
 * Rule 45: every pair of faces of `mesh` that share no edge and meet,
 * one message each.
 * @internal
 */
export function checkFacesMeet(mesh: HalfEdgeMesh, opts: { band?: number } = {}): string[] {
    const positions = [...mesh.vertices.values()].map((v) => v.position);
    if (positions.length === 0) return [];
    const magnitude = Math.max(...positions.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z))));
    const scale = scaleFor(positions);
    const band = opts.band ?? relativeCoincidenceTolerance(scale, magnitude);
    // Two corners within the model's linear tolerance are one (the weld a Boolean reads its operands at).
    const corner = Math.max(band, LINEAR_REL * scale);
    const reads: FaceRead[] = [];
    for (const face of mesh.faces.values()) {
        const r = readFace(mesh, face);
        if (r) reads.push(r);
    }
    // Connected components, by union-find over the edges.
    const parent = new Map<Vertex, Vertex>();
    const find = (v: Vertex): Vertex => {
        let r = v;
        while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!;
        parent.set(v, r);
        return r;
    };
    for (const h of mesh.halfEdges.values()) if (h.twin) { const a = find(h.vertex), b = find(h.twin.vertex); if (a !== b) parent.set(a, b); }
    const shellOf = (r: FaceRead): Vertex | null => { const v = r.vertices.values().next().value; return v ? find(v) : null; };
    reads.sort((x, y) => x.lo.x - y.lo.x);
    const errors: string[] = [];
    for (let i = 0; i < reads.length; i++) {
        const f = reads[i];
        for (let j = i + 1; j < reads.length; j++) {
            const g = reads[j];
            const pad = band + f.sag + g.sag;
            if (g.lo.x - pad > f.hi.x) break;
            if (!overlaps(f, g, pad) || shellOf(f) !== shellOf(g)) continue;
            if ([...f.edges].some((h) => g.edges.has(h))) continue;
            // A corner of both: a vertex they share, or two at one point (a
            // solid pinched at a corner stays one, ADR-110 ruling 5).
            const shared = [...f.vertices].filter((v) => g.vertices.has(v)
                || [...g.vertices].some((w) => w.position.distanceTo(v.position) <= corner + vertexTolerance(v) + vertexTolerance(w)));
            const p = touch(mesh, f, g, shared, band, corner) ?? touch(mesh, g, f, shared, band, corner);
            if (p) {
                errors.push(`Faces ${f.face.id} and ${g.face.id}: share no edge and touch at (${p.toArray().map((x) => x.toPrecision(9)).join(', ')}) (rule 45)`);
                continue;
            }
            if (crosses(f, g, pad, shared, corner)) errors.push(`Faces ${f.face.id} and ${g.face.id}: share no edge and pass through each other (rule 45)`);
        }
    }
    return errors;
}

/**
 * Rule 45's reading, for `FacesMeetCore`.
 * @internal
 */
export const FACES_MEET_IMPL: FacesMeetImpl = { checkFacesMeet };

registerFacesMeetImpl(FACES_MEET_IMPL);
