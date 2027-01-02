/**
 * ADR-108 Layer 4 — a closed result that crosses itself, resolved as the
 * union of what it encloses (limitation "a closed result that crosses
 * itself is named, not resolved"; `SelfCrossing.ts` finds the curves).
 *
 * A loft whose corners pair the wrong way round, a revolve whose profile
 * meets itself, a sweep round a corner tighter than its profile: the shell
 * is closed and valid, but its faces run through each other, so which side
 * is inside is not one bit per face. The solid it means is the region its
 * shell winds round (winding number ≠ 0), as `RevolveAcrossAxis.ts` reads a
 * profile across its axis as the union of its two sides.
 *
 * {@link selfUnionShell}:
 *
 * 1. **Apart.** Each face of the shell is copied out as a sheet of its own
 *    (its own vertices and edges), so cutting one face never meets the
 *    edge another face's cut made at the same place (an imprint into one
 *    shell reuses that edge, and the second face stays whole).
 * 2. **Cut.** Each sheet is imprinted with the curves where its face
 *    crosses the others (exact: `imprintCurveOfFaceCurve`). Flat faces
 *    are instead drawn in their planes with those curves, every face of a
 *    plane in one drawing (`SelfUnionFlat.ts`), so faces that overlap
 *    across an area and a face whose outline crosses itself (a bow tie)
 *    come apart into regions; a region is a piece. A flat face with no
 *    area (its outline on one line) bounds nothing and goes.
 * 3. **Classify.** Each piece is read at the points inside it farthest
 *    from its outline, a step to each side: the generalized winding number
 *    of the shell as built (its tessellation's solid angles, `4π` a turn;
 *    a flat face's fan, the chain its outline bounds) there. The points must agree, or the shell is left as built. A piece with the
 *    union (winding ≠ 0) on exactly one side bounds it and is kept, turned
 *    over when the union lies in front of it; a piece with the union on
 *    both sides, or on neither, goes. Regions of a plane read alike are
 *    drawn again as one, so the plane's kept area is one face per region.
 * 4. **Sew.** The kept pieces go into one mesh, each edge split where
 *    another piece's corner lies on it, and each use of an edge made the
 *    twin of one running the other way along it (where four meet, the
 *    pairs that close a wedge of the union).
 * 5. **Check.** The result must be closed shells that `validateMesh`
 *    passes, with a positive volume; otherwise nothing changes and the
 *    crossing is reported as before.
 *
 * The shell's own mesh is changed only at the end, when every step held
 * (a kernel step that throws before then leaves it as built): its
 * entities are replaced by the result's.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { HalfEdgeMesh as Mesh } from './HalfEdgeMesh';
import { withCurveGridsInPlace } from './CurveGridShare';
import { imprint, type ImprintCurve } from './Imprint';
import { copyPartOrClone } from './PartCopy';
import { turnFaceOver } from './MirrorPlacement';
import { RimSampler } from './RimSampler';
import { faceRoute, sampleFace } from './FaceSamplers';
import { booleanChord } from './BooleanScale';
import { activeWeldTolerance } from './Cutter';
import { clearRingEntries, linkTwins, retargetEnd, setOutgoing } from './LinkSplice';
import { writeRingFromThreading } from './VertexRing';
import { validateMesh, computeSignedVolume } from './MeshValidator';
import { newEntityId } from './EntityId';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { SELF_UNION_STEP_REACH, SELF_UNION_STEP_REL } from '../math/tolerances/halfEdge';
import { earcut } from '../math/earcut';
import {
    boundsNoArea, cellSheet, crossingItem, edgesBetween, faceLoops, flatGroups, groupItems, outlineFan, planeCells, to2, to3, winding2,
    type FlatGroup, type FlatPlane, type PlaneCell,
} from './SelfUnionFlat';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * Why the shell was left as it was.
 * @internal
 */
export type SelfUnionRefusal =
    | 'not-closed'
    | 'uncut'
    | 'unclassified'
    | 'nothing-kept'
    | 'not-sewn'
    | 'invalid'
    | 'threw';

/**
 * What {@link selfUnionShell} did.
 * @internal
 */
export type SelfUnionResult =
    | { kind: 'resolved'; faces: Face[] }
    | { kind: 'refused'; reason: SelfUnionRefusal; detail: string };

const refuse = (reason: SelfUnionRefusal, detail: string): SelfUnionResult => ({ kind: 'refused', reason, detail });

/** The ids a face's sheet keeps: the face, its loops' half-edges and their twins, their vertices. */
function faceClosure(mesh: HalfEdgeMesh, face: Face, into: Set<string>): void {
    into.add(face.id);
    const loops = [mesh.getFaceHalfEdges(face, 'outer')];
    for (let i = 0; i < face.innerLoops.length; i++) loops.push(mesh.getFaceHalfEdges(face, i));
    for (const loop of loops) {
        for (const h of loop) {
            into.add(h.id);
            into.add(h.vertex.id);
            if (h.twin) { into.add(h.twin.id); into.add(h.twin.vertex.id); }
        }
    }
}

/** A triangle of a face's tessellation, with its normal (the face's, where flat). */
interface Tri {
    vertices: [Vector3, Vector3, Vector3];
    normal: Vector3;
    faceId: string;
}

/**
 * Every face of `mesh` as triangles, sampled as the Boolean samples it
 * (one rim sampler, so faces meeting on a curved edge share its points).
 */
function trianglesOf(mesh: HalfEdgeMesh): Tri[] {
    const out: Tri[] = [];
    const sampler = new RimSampler(mesh, booleanChord());
    for (const face of mesh.faces.values()) {
        const sampled = sampleFace(mesh, face, faceRoute(mesh, face, sampler), sampler);
        if (!sampled) continue;
        const { positions: p, triangles: t, planes } = sampled;
        for (let i = 0; i < t.length; i += 3) {
            const a = p[t[i]], b = p[t[i + 1]], c = p[t[i + 2]];
            const n = planes.kind === 'face' ? planes.normal.clone() : b.clone().sub(a).cross(c.clone().sub(a));
            if (!(n.lengthSq() > 0)) continue;
            out.push({ vertices: [a.clone(), b.clone(), c.clone()], normal: n.normalize(), faceId: face.id });
        }
    }
    return out;
}

/** Solid angle of triangle `abc` seen from `p` (Van Oosterom–Strackee). */
function solidAngle(p: Vector3, a: Vector3, b: Vector3, c: Vector3): number {
    const x = a.clone().sub(p), y = b.clone().sub(p), z = c.clone().sub(p);
    const lx = x.length(), ly = y.length(), lz = z.length();
    const det = x.dot(y.clone().cross(z));
    const den = lx * ly * lz + x.dot(y) * lz + y.dot(z) * lx + z.dot(x) * ly;
    return 2 * libm.atan2(det, den);
}

/** The winding number of the triangles round `p`, rounded to a whole number. */
function windingAt(tris: readonly Tri[], p: Vector3): number {
    let sum = 0;
    for (const t of tris) {
        const [a, b, c] = t.vertices;
        sum += solidAngle(p, a, b, c);
    }
    return Math.round(sum / (4 * Math.PI));
}

/** Samples read per piece; they must agree. */
const VOTES = 5;

/**
 * Points well inside `face`'s tessellation, with the normal there: the
 * centroids of the triangles farthest from its outline (a twisted wall's
 * largest triangle sits at a corner, where a step off it can cross the
 * face beside it).
 */
function samplesOf(mesh: HalfEdgeMesh, face: Face, tris: readonly Tri[]): Sample[] {
    const rim: Vector3[] = [];
    const loops = [mesh.getFaceHalfEdges(face, 'outer')];
    for (let i = 0; i < face.innerLoops.length; i++) loops.push(mesh.getFaceHalfEdges(face, i));
    for (const h of loops.flat()) rim.push(...sampleHalfEdgeUniform(h, EDGE_SAMPLES, mesh));
    const out: Sample[] = [];
    for (const t of tris) {
        if (t.faceId !== face.id) continue;
        const [a, b, c] = t.vertices;
        if (!(b.clone().sub(a).cross(c.clone().sub(a)).lengthSq() > 0)) continue;
        const p = a.clone().add(b).add(c).divideScalar(3);
        let reach = Infinity;
        for (const q of rim) reach = Math.min(reach, q.distanceTo(p));
        out.push({ p, n: t.normal.clone().normalize(), reach });
    }
    return out.sort((x, y) => y.reach - x.reach).slice(0, VOTES);
}

/** A point of a piece and its normal, with how far it is from the piece's outline. */
interface Sample { p: Vector3; n: Vector3; reach: number }

/**
 * A piece read at `samples`, a step to each side: `drop` (the union on
 * both sides or neither), `keep` (behind it), `turn` (in front of it), or
 * `null` when the samples disagree (a crossing was not cut).
 */
function classify(shellTris: readonly Tri[], samples: readonly Sample[], diag: number): 'drop' | 'keep' | 'turn' | null {
    let keepVotes = 0, turnVotes = 0;
    for (const x of samples) {
        // A step each way, within its distance to the outline, so the step stays on this piece.
        const step = Math.min(x.reach / 2, Math.max(diag * SELF_UNION_STEP_REL, x.reach * SELF_UNION_STEP_REACH));
        const front = windingAt(shellTris, x.p.clone().addScaledVector(x.n, step));
        const back = windingAt(shellTris, x.p.clone().addScaledVector(x.n, -step));
        if ((front !== 0) !== (back !== 0)) { keepVotes++; if (front !== 0) turnVotes++; }
    }
    // The samples must agree: a piece they split runs through the shell.
    if ((keepVotes !== 0 && keepVotes !== samples.length) || (turnVotes !== 0 && turnVotes !== keepVotes)) return null;
    if (keepVotes === 0) return 'drop';
    return turnVotes !== 0 ? 'turn' : 'keep';
}

/** Points well inside a plane region (its triangles farthest from its outline), with the plane's normal. */
function cellSamples(group: FlatGroup, cell: PlaneCell, tol: number): Sample[] {
    const flat: number[] = [];
    const holeStarts: number[] = [];
    for (const q of cell.ring2) flat.push(q.x, q.y);
    for (const h of cell.holes2) { holeStarts.push(flat.length / 2); for (const q of h) flat.push(q.x, q.y); }
    const tri = earcut(flat, holeStarts.length > 0 ? holeStarts : undefined);
    const rims = [cell.ring2, ...cell.holes2];
    const out: Sample[] = [];
    for (let i = 0; i < tri.length; i += 3) {
        const [a, b, c] = [tri[i], tri[i + 1], tri[i + 2]];
        const ax = flat[2 * a], ay = flat[2 * a + 1], bx = flat[2 * b], by = flat[2 * b + 1], cx = flat[2 * c], cy = flat[2 * c + 1];
        if (!(Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) > 0)) continue;
        const x = (ax + bx + cx) / 3, y = (ay + by + cy) / 3;
        let reach = Infinity;
        for (const r of rims) {
            for (let k = 0; k < r.length; k++) {
                const p = r[k], q = r[(k + 1) % r.length];
                const dx = q.x - p.x, dy = q.y - p.y;
                const len = dx * dx + dy * dy;
                const t = len > 0 ? Math.max(0, Math.min(1, ((x - p.x) * dx + (y - p.y) * dy) / len)) : 0;
                reach = Math.min(reach, hypot2(x - p.x - dx * t, y - p.y - dy * t));
            }
        }
        // A sliver along a straight run of the outline reads nothing.
        if (reach > tol) out.push({ p: to3(group.plane, { x, y }), n: group.plane.normal.clone(), reach });
    }
    return out.sort((u, v) => v.reach - u.reach).slice(0, VOTES);
}

/** The face of `group` that covers the plane point `p` (its outline winds round it), for the region's attributes. */
function coveringFace(mesh: HalfEdgeMesh, group: FlatGroup, p: Vector3): Face {
    const q = to2(group.plane, p);
    for (const f of group.faces) {
        let w = 0;
        for (const loop of faceLoops(mesh, f)) w += winding2(loop.map((h) => to2(group.plane, h.vertex.position)), q);
        if (w !== 0) return f;
    }
    return group.faces[0];
}

/** One use of an edge in a kept piece, read for the sew. */
interface Use {
    h: HalfEdge;
    /** Its ends' clusters, low first, and whether it runs low → high. */
    lo: number;
    hi: number;
    up: boolean;
    /** The edge's direction low → high, its middle, and the direction from it into the piece. */
    e: Vector3;
    mid: Vector3;
    into: Vector3;
    /** The piece's outward normal beside the edge. */
    n: Vector3;
}

/**
 * Pair the uses of one edge's place (two or four, half each way): two
 * run opposite ways; four are taken round the edge, and each is paired
 * with the next one round whose wedge between them holds the piece's own
 * inside (the union lies behind each piece). `null` when they cannot be.
 */
function pairUses(uses: readonly Use[]): Array<[Use, Use]> | null {
    const ups = uses.filter((u) => u.up), downs = uses.filter((u) => !u.up);
    if (ups.length !== downs.length || ups.length === 0 || ups.length > 2) return null;
    if (ups.length === 1) return [[ups[0], downs[0]]];
    const e = uses[0].e;
    const x = uses[0].into.clone().sub(e.clone().multiplyScalar(uses[0].into.dot(e))).normalize();
    const y = e.clone().cross(x);
    const angle = (u: Use): number => libm.atan2(u.into.dot(y), u.into.dot(x));
    const round = [...uses].sort((a, b) => angle(a) - angle(b));
    // The wedge from `a` on round to the next holds `a`'s inside when the
    // side behind `a` (−n) turns that way about the edge.
    const opens = (a: Use): boolean => a.n.clone().negate().dot(e.clone().cross(a.into)) > 0;
    for (const start of [0, 1]) {
        const pairs: Array<[Use, Use]> = [];
        for (let k = start; k < start + 4; k += 2) {
            const a = round[k % 4], b = round[(k + 1) % 4];
            if (a.up === b.up || !opens(a)) break;
            pairs.push([a, b]);
        }
        if (pairs.length === 2) return pairs;
    }
    return null;
}

/**
 * The kept pieces (each a one-face sheet of its own) sewn into one mesh:
 * each use paired with one running the other way along the same curve
 * (`pairUses`), the pair made twins and their ends one vertex. A string
 * says why it could not be.
 */
function sew(pieces: readonly HalfEdgeMesh[], diag: number): HalfEdgeMesh | string {
    const tol = Math.max(activeWeldTolerance(), diag * RESOLUTION_REL);
    // Read before the corners are added: a twisted piece with a fifth
    // corner on its outline has no triangulation, and the split changes
    // no point of any piece.
    const trisOf = pieces.map((m) => trianglesOf(m));
    splitAtCorners(pieces, tol);
    // Clusters of coincident vertices.
    const reps: Vector3[] = [];
    const clusterOf = new Map<Vertex, number>();
    const cluster = (v: Vertex): number => {
        let c = clusterOf.get(v);
        if (c !== undefined) return c;
        c = reps.findIndex((p) => p.distanceTo(v.position) <= tol);
        if (c < 0) { c = reps.length; reps.push(v.position.clone()); }
        clusterOf.set(v, c);
        return c;
    };
    const faces: Face[] = [];
    const uses: Use[] = [];
    for (const [k, m] of pieces.entries()) {
        const tris = trisOf[k];
        for (const f of m.faces.values()) {
            faces.push(f);
            const loops = [m.getFaceHalfEdges(f, 'outer')];
            for (let i = 0; i < f.innerLoops.length; i++) loops.push(m.getFaceHalfEdges(f, i));
            for (const loop of loops) {
                for (const h of loop) {
                    const a = cluster(h.twin!.vertex), b = cluster(h.vertex);
                    if (a === b) return 'A piece has an edge from a point to itself.';
                    const up = a < b;
                    const p0 = (up ? h.twin!.vertex : h.vertex).position, p1 = (up ? h.vertex : h.twin!.vertex).position;
                    const mid = midOf(h, m);
                    const e = p1.clone().sub(p0).normalize();
                    // The triangle of this piece nearest the edge's middle.
                    let best: Tri | null = null, bestD = Infinity;
                    for (const t of tris) {
                        if (t.faceId !== f.id) continue;
                        const c = t.vertices[0].clone().add(t.vertices[1]).add(t.vertices[2]).divideScalar(3);
                        const d = c.distanceTo(mid);
                        if (d < bestD) { bestD = d; best = t; }
                    }
                    if (!best) return 'A piece has no area beside its edge.';
                    const c = best.vertices[0].clone().add(best.vertices[1]).add(best.vertices[2]).divideScalar(3);
                    const into = c.sub(mid);
                    into.sub(e.clone().multiplyScalar(into.dot(e))).normalize();
                    uses.push({ h, lo: Math.min(a, b), hi: Math.max(a, b), up, e, mid, into, n: best.normal.clone().normalize() });
                }
            }
        }
    }
    // Uses of one place: the same two clusters and the same middle.
    const groups: Use[][] = [];
    for (const u of uses) {
        const g = groups.find((x) => x[0].lo === u.lo && x[0].hi === u.hi && x[0].mid.distanceTo(u.mid) <= tol * 10);
        if (g) g.push(u); else groups.push([u]);
    }
    // Union-find on the vertices the pairs join.
    const parent = new Map<Vertex, Vertex>();
    const find = (v: Vertex): Vertex => {
        let r = v;
        while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
        parent.set(v, r);
        return r;
    };
    const join = (a: Vertex, b: Vertex): void => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(rb, ra); };
    const pairs: Array<[HalfEdge, HalfEdge]> = [];
    for (const g of groups) {
        const pr = pairUses(g);
        if (!pr) return `${g.length} piece edges meet at one place and cannot be paired.`;
        for (const [a, b] of pr) {
            join(a.h.twin!.vertex, b.h.vertex);
            join(a.h.vertex, b.h.twin!.vertex);
            pairs.push([a.h, b.h]);
        }
    }
    const halves: HalfEdge[] = uses.map((u) => u.h);
    for (const [x, y] of pairs) {
        y.curve = x.curve;
        linkTwins(x, y);
    }
    for (const h of halves) retargetEnd(h, find(h.vertex));
    // Pieces copied from one shell share ids: one is minted again.
    const out = new Mesh();
    const claim = <T extends { id: string }>(map: Map<string, T>, x: T): void => {
        if (map.get(x.id) === x) return;
        if (map.has(x.id)) x.id = newEntityId();
        map.set(x.id, x);
    };
    for (const f of faces) { f.isSimpleCache = null; claim(out.faces, f); }
    for (const h of halves) {
        claim(out.halfEdges, h);
        claim(out.vertices, h.vertex);
    }
    for (const h of halves) {
        clearRingEntries(h);
        setOutgoing(h.twin!.vertex, h);
    }
    writeRingFromThreading(halves);
    return copyPartOrClone(out, new Set([...out.faces.keys(), ...out.halfEdges.keys(), ...out.vertices.keys()]));
}

/**
 * Split each piece's edges at every corner of another piece that lies
 * inside them: a cut that ends on the edge of a face no curve crossed
 * leaves that face's edge whole, and the sew pairs edges end to end.
 */
function splitAtCorners(pieces: readonly HalfEdgeMesh[], tol: number): void {
    const corners: Vector3[] = [];
    for (const m of pieces) for (const v of m.vertices.values()) {
        if (!corners.some((c) => c.distanceTo(v.position) <= tol)) corners.push(v.position.clone());
    }
    for (const m of pieces) {
        for (let pass = 0; pass < corners.length; pass++) {
            let split = false;
            for (const f of [...m.faces.values()]) {
                const loops = [m.getFaceHalfEdges(f, 'outer')];
                for (let i = 0; i < f.innerLoops.length; i++) loops.push(m.getFaceHalfEdges(f, i));
                for (const h of loops.flat()) {
                    const a = h.twin!.vertex.position, b = h.vertex.position;
                    const pts = sampleHalfEdgeUniform(h, EDGE_SAMPLES, m);
                    let pad = 0;
                    for (let i = 1; i < pts.length; i++) pad = Math.max(pad, pts[i].distanceTo(pts[i - 1]) / 4);
                    const hit = corners.find((c) => c.distanceTo(a) > tol && c.distanceTo(b) > tol
                        && pts.some((_, i) => i > 0 && segmentDistance(c, pts[i - 1], pts[i]) <= tol + (h.curve.type === 'line' ? 0 : pad)));
                    if (!hit) continue;
                    m.splitEdge(h, hit);
                    split = true;
                    break;
                }
                if (split) break;
            }
            if (!split) break;
        }
    }
}

/** Samples along an edge for the corner test. */
const EDGE_SAMPLES = 33;

/** The distance from `p` to the segment `ab`. */
function segmentDistance(p: Vector3, a: Vector3, b: Vector3): number {
    const ab = b.clone().sub(a);
    const len = ab.lengthSq();
    const t = len > 0 ? Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / len)) : 0;
    return p.distanceTo(a.clone().addScaledVector(ab, t));
}

/** A point in the middle of `h`'s curve. */
function midOf(h: HalfEdge, mesh: HalfEdgeMesh): Vector3 {
    const pts = sampleHalfEdgeUniform(h, 3, mesh);
    return pts.length >= 3 ? pts[1].clone() : h.vertex.position.clone().add(h.twin!.vertex.position).multiplyScalar(0.5);
}

/** Is every half-edge of `mesh` between two faces? */
function closed(mesh: HalfEdgeMesh): boolean {
    for (const h of mesh.halfEdges.values()) if (!h.face || !h.twin?.face) return false;
    return mesh.faces.size > 0;
}

/**
 * Resolve the closed shell `faces` (every face of one closed shell of
 * `mesh`) as the union of what it winds round; `curvesOf` holds the
 * curves where each face crosses another. See the module comment.
 * @internal
 */
export function selfUnionShell(
    mesh: HalfEdgeMesh, faces: readonly Face[], curvesOf: ReadonlyMap<Face, readonly ImprintCurve[]>,
    flatSeeds: ReadonlySet<Face> = new Set(),
): SelfUnionResult {
    const shellIds = new Set<string>();
    for (const f of faces) faceClosure(mesh, f, shellIds);
    // Steps 1–4 read `mesh` and change only copies, so a kernel step that
    // throws there leaves the shell as built: it is then named, as before.
    let out: HalfEdgeMesh;
    try {
        const r = unionOf(mesh, faces, curvesOf, shellIds, flatSeeds);
        if (!(r instanceof Mesh)) return r;
        out = r;
    } catch (e) {
        return refuse('threw', e instanceof Error ? e.message : String(e));
    }

    // 5: the shell's entities replaced by the result's.
    return replaceShell(mesh, shellIds, out);
}

/** Steps 1–4: the shell's union, sewn and checked, in a mesh of its own. */
function unionOf(
    mesh: HalfEdgeMesh, faces: readonly Face[], curvesOf: ReadonlyMap<Face, readonly ImprintCurve[]>,
    shellIds: ReadonlySet<string>, flatSeeds: ReadonlySet<Face>,
): HalfEdgeMesh | SelfUnionResult {
    const shell = copyPartOrClone(mesh, shellIds);
    if (!closed(shell)) return refuse('not-closed', /* internal */ 'The faces given are not one closed shell.');
    let diag = 0;
    {
        const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
        for (const v of shell.vertices.values()) { lo.min(v.position); hi.max(v.position); }
        diag = lo.distanceTo(hi);
    }
    const tol = Math.max(activeWeldTolerance(), diag * RESOLUTION_REL);

    // Flat faces are resolved as drawings in their planes
    // (`SelfUnionFlat.ts`): faces that overlap in a plane or fold through
    // themselves must be; the winding number reads each as the chain its
    // outline bounds (a fan), whatever its tessellation makes of a bow tie.
    const drawsIn = (f: Face, plane: FlatPlane): boolean => (curvesOf.get(f) ?? []).every((c) => crossingItem(plane, c, tol) !== null);
    const groups = flatGroups(mesh, faces, flatSeeds, tol, drawsIn);
    if (typeof groups === 'string') return refuse('uncut', groups);
    const inGroup = new Set(groups.flatMap((g) => g.faces.map((f) => f.id)));
    const shellTris = trianglesOf(shell).filter((t) => !inGroup.has(t.faceId));
    for (const id of inGroup) {
        for (const vertices of outlineFan(shell, shell.faces.get(id)!)) {
            const [a, b, c] = vertices;
            shellTris.push({ vertices, normal: b.clone().sub(a).cross(c.clone().sub(a)), faceId: id });
        }
    }

    // 1–3: each face apart, cut, its pieces classified.
    const kept: HalfEdgeMesh[] = [];
    for (const g of groups) {
        const segments = groupItems(mesh, g, curvesOf, tol);
        if (typeof segments === 'string') return refuse('uncut', segments);
        // Each region of the drawing read; then the regions read alike
        // merged (the drawing again, of the edges between regions read
        // differently) and read again, so a plane's kept area is as few
        // faces as it is regions.
        let cells: PlaneCell[] | string = planeCells(g.plane, segments, tol);
        for (let pass = 0; pass < 2; pass++) {
            if (typeof cells === 'string') return refuse('uncut', cells);
            const read: Array<{ cell: PlaneCell; verdict: 'drop' | 'keep' | 'turn'; at: Vector3 }> = [];
            for (const cell of cells) {
                const samples = cellSamples(g, cell, tol);
                if (samples.length === 0) return refuse('unclassified', /* internal */ 'A region of a plane the shell overlaps in has no area to read.');
                const verdict = classify(shellTris, samples, diag);
                if (!verdict) return refuse('unclassified', /* internal */ 'A region of a plane the shell overlaps in lies partly inside and partly outside.');
                read.push({ cell, verdict, at: samples[0].p });
            }
            if (pass === 0) {
                cells = planeCells(g.plane, edgesBetween(cells, read.map((r) => r.verdict)), tol);
                continue;
            }
            for (const { cell, verdict, at } of read) {
                if (verdict === 'drop') continue;
                kept.push(cellSheet(cell, g.plane, verdict === 'turn', coveringFace(mesh, g, at), tol));
            }
        }
    }
    for (const f of faces) {
        if (inGroup.has(f.id) || boundsNoArea(mesh, f, tol)) continue;
        const ids = new Set<string>();
        faceClosure(mesh, f, ids);
        const sheet = copyPartOrClone(mesh, ids);
        const sf = sheet.faces.get(f.id);
        if (!sf) return refuse('uncut', /* internal */ `Face ${f.id} could not be copied out.`);
        const curves = curvesOf.get(f) ?? [];
        if (curves.length > 0) {
            // A curve along the face's own outline (the other face crosses
            // it there) cuts nothing here.
            imprint(sheet, [...curves], [sf]);
        }
        const tris = trianglesOf(sheet);
        const drop = new Set<string>();
        const turn: Face[] = [];
        for (const piece of [...sheet.faces.values()]) {
            const samples = samplesOf(sheet, piece, tris);
            if (samples.length === 0) return refuse('unclassified', /* internal */ `A piece of face ${f.id} has no area to read.`);
            // The samples must agree: a piece they split runs through the
            // shell, so a crossing was not cut and the union is unknown.
            const verdict = classify(shellTris, samples, diag);
            if (!verdict) return refuse('unclassified', /* internal */ `A piece of face ${f.id} lies partly inside and partly outside.`);
            if (verdict === 'drop') { drop.add(piece.id); continue; }
            if (verdict === 'turn') turn.push(piece);
        }
        // Each kept piece apart: two pieces of one face may bound the
        // union from opposite sides (one turned over), so they cannot keep
        // the edge between them.
        for (const piece of [...sheet.faces.values()]) {
            if (drop.has(piece.id)) continue;
            const keepIds = new Set<string>();
            faceClosure(sheet, piece, keepIds);
            const part = sheet.faces.size === 1 ? sheet : copyPartOrClone(sheet, keepIds);
            if (turn.includes(piece)) turnFaceOver(part, part.faces.get(piece.id)!);
            kept.push(part);
        }
    }
    if (kept.length === 0) return refuse('nothing-kept', /* internal */ 'No piece of the shell bounds what it encloses.');

    // 4: one mesh, sewn.
    const out = sew(kept, diag);
    if (typeof out === 'string') return refuse('not-sewn', out);
    if (!closed(out)) return refuse('not-sewn', /* internal */ 'The kept pieces did not close into a shell.');
    const errors = validateMesh(out);
    if (errors.length > 0) return refuse('invalid', /* internal */ `The result is not valid: ${String(errors[0])}`);
    if (!(computeSignedVolume(out) > 0)) return refuse('invalid', /* internal */ 'The result encloses no volume.');
    return out;
}

/** Step 5: the shell's entities in `mesh` replaced by `out`'s. */
function replaceShell(mesh: HalfEdgeMesh, shellIds: ReadonlySet<string>, out: HalfEdgeMesh): SelfUnionResult {
    // Each payload's shared surfaces put back first: the records of two payloads are joined.
    const json = withCurveGridsInPlace(mesh.toJSON() as { vertices: { id: string }[]; halfEdges: { id: string }[]; faces: { id: string }[] } & Record<string, unknown>);
    const fresh = withCurveGridsInPlace(out.toJSON() as typeof json);
    json.vertices = json.vertices.filter((v) => !shellIds.has(v.id)).concat(fresh.vertices);
    json.halfEdges = json.halfEdges.filter((h) => !shellIds.has(h.id)).concat(fresh.halfEdges);
    json.faces = json.faces.filter((f) => !shellIds.has(f.id)).concat(fresh.faces);
    mesh.fromJSON(json);
    const ids = new Set(fresh.faces.map((f) => f.id));
    return { kind: 'resolved', faces: [...mesh.faces.values()].filter((f) => ids.has(f.id)) };
}

