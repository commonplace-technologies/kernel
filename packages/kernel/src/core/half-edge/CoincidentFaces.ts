/**
 * Validator rule 36 — coincident vertices and faces within one shell.
 *
 * Every other rule reads a face, a loop or a ring on its own, so a
 * connected piece of the mesh that lies on itself passes them all. The
 * old pull of a closed band (`extrudeFace` on a cylinder's wall), before an earlier
 * fix, copied the band's loop vertex by vertex: each closed rim's copy
 * got two vertices at one point, and the walls swept from the seam's two
 * halves lay on each other. On ABC 00060671 that closed solid had one
 * coincident face pair and two coincident vertex pairs, and it validated.
 *
 * Two statements, read per connected component (vertices joined by
 * edges that bound a face), because two shells placed on each other are
 * valid and separate (ADR-034 row 4; the live compositor shows them as
 * one). A wire does not join them: a line drawn from one such shell to
 * the other leaves two shells, each a surface on its own.
 *
 * - **36a, a closed curve split at a doubled vertex.** A curved edge
 *   whose two ends are two vertices at one point. A closed curve is a
 *   self-loop on one vertex; two vertices there is the copy above. (Two
 *   vertices at one point are not, in general, a defect: two solids
 *   touching at a corner stay apart, ADR-110 ruling 5, and two sheets
 *   whose crossing stops inside one keep a copy each, a live limitation.)
 * - **36b, coincident faces.** Two faces of one component whose
 *   boundaries are the same curves (each half-edge of one matched by one
 *   of the other: the same two end points, the same midpoint) and whose
 *   faces are the same surface region (the same area and centroid, from
 *   the faces' moments, `FaceArea.computeFaceMoments`). The moments tell
 *   apart faces that share a boundary and are different regions: the two
 *   halves of a sphere on its equator, the two domes of a lens.
 *
 * The band is rounding: a few ulps of the mesh's largest coordinate (the
 * floor rules 26, 31 and 34 use), widened at a tolerant vertex or edge by
 * its tolerance (ADR-126 D4, as rules 24 and 35 widen). Not the weld band
 * (`relativeCoincidenceTolerance`): the kernel builds faces thin on
 * purpose below it (an extrude of 1e-12, the drag-start extrude), which
 * rule 34 also passes, and the fuzzer's soak extrudes a 1e-12 slab and
 * then a wall of it. Every defect this rule was written for lies on
 * itself to rounding.
 *
 * - **36c, flat faces overlapping in one plane.** Two flat faces of one
 *   component in one plane (every corner of each within the band of the
 *   other's plane) whose regions share area: facing each other, the
 *   solid's two sides touch there and the shell is no surface (a grow
 *   fallback's prism laid against the wall it stands beside, 2026-11-17);
 *   facing the same way, the shell folds over itself. 36b's pairs are
 *   the special case of the same boundary and are reported there only.
 *   The shared area is read off the two faces' triangulations (each a
 *   partition of its region, so the sum of the triangles' pairwise
 *   intersections is the shared area). The bar is a strip along the
 *   faces' boundaries as wide as the weld band (`relativeCoincidenceTolerance`),
 *   and a millionth of the smaller face: a sliver of rounding along a
 *   shared edge is below it, and so is a wall the kernel builds thin on
 *   purpose (the 1e-12 drag-start extrude lays its walls on the solid's
 *   own, facing them, over a strip 1e-12 wide).
 *
 *   36c runs only when asked (`validateMesh`'s `checkFlatOverlap`): the
 *   kernel still builds states it reports, and tests pin them valid. An
 *   inward `extrudeFace` on a solid lays its new walls on the solid's own
 *   walls, facing them; a profile revolved in its own plane sweeps facets
 *   onto each other; a sweep that crosses itself is kept and named
 *   (ADR-108 Layer 4). Default-on waits on retiring those.
 *
 * Not read by 36b or 36c: the layers of a sheet folded shut. An open,
 * flat, straight-edged component (what Fold turns, ADR-123) whose faces
 * are joined across creases at ±180°, or across creases Fold folded
 * (and across creases left flat, in a stack with a fold), lies on itself
 * by design, as paper folded flat or rolled onto itself
 * does (`foldedStacks`).
 *
 * What it does not see: two curved faces of one shell that overlap
 * without the same boundary. That needs a surface intersection, not a
 * comparison, and is left to the Booleans' own checks.
 *
 * Loaded off the first-paint path; `CoincidentFacesCore.ts` is the eager
 * seam.
 *
 * @module
 */
import { Vector3 } from '../math/linear';
import { earcut } from '../math/earcut';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { computeFaceMoments } from './FaceArea';
import { M_AREA, M_AREA_P } from './SurfaceMoments';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { meshHasTolerance } from './ToleranceOps';
import { edgeTolerance, vertexTolerance } from './TouchBand';
import { hasRails, isRuledChain } from './FaceSurface';
import { relativeCoincidenceTolerance, scaleFor } from '../math/ScaleRelativeTolerance';
import { APPROXIMATION_REL, FLOAT64_EPSILON } from '../math/tolerances/basis';
import { COPLANAR_DIRECTION_CELL } from '../math/tolerances/halfEdge';
import { FOLD_FLAT_ANGLE } from '../math/tolerances/folding';
import { registerCoincidentFacesImpl, type CoincidentFacesImpl } from './CoincidentFacesCore';
import * as libm from '../math/fdlibm';

/**
 * Rule 36b's band on two faces' areas and centroids, relative to the
 * larger face's size: their moments come from the same routes on the same
 * boundary, so a coincident pair agrees to rounding, and a quadrature
 * route (a curved face) to its own accuracy. Two different regions on one
 * boundary differ at the faces' own scale.
 */
const MOMENT_MATCH_REL = APPROXIMATION_REL;

/**
 * Rule 36's band, in ulps of the mesh's largest coordinate: two points
 * this close are one point to rounding (rules 26, 31 and 34 use the
 * same floor).
 */
const ROUNDING_ULPS = 64;

/** Union-find over indices. */
function makeUnion(n: number): { find(i: number): number; join(a: number, b: number): void } {
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (i: number): number => {
        let r = i;
        while (parent[r] !== r) r = parent[r];
        while (parent[i] !== r) { const next = parent[i]; parent[i] = r; i = next; }
        return r;
    };
    return { find, join(a, b) { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; } };
}

/** Vertices at most whose bands the cluster grid's cells leave out of their size (see `checkCoincidentFaces`). */
const WIDE_VERTICES_MAX = 256;

/**
 * Rule 36's messages: one per coincident vertex pair and one per
 * coincident face pair, within one component. Each 36b pair is also
 * pushed, by face id, onto `pairs` when given: a caller acting on the
 * pairs reads them there, not out of the messages.
 * @internal
 */
export function checkCoincidentFaces(mesh: HalfEdgeMesh, opts?: { flatOverlap?: boolean }, pairs?: [string, string][]): string[] {
    const verts = [...mesh.vertices.values()];
    if (verts.length < 2) return [];
    const index = new Map<Vertex, number>();
    verts.forEach((v, i) => index.set(v, i));
    let coord = 0;
    for (const v of verts) {
        const p = v.position;
        coord = Math.max(coord, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
    }
    const scale = scaleFor(verts.map((v) => v.position));
    const base = ROUNDING_ULPS * FLOAT64_EPSILON * coord;
    const tolerant = meshHasTolerance(mesh);
    const vtol = tolerant ? verts.map((v) => vertexTolerance(v)) : null;

    // Components (vertices joined by edges with a face on a side; a wire
    // joins no shells).
    const comp = makeUnion(verts.length);
    const errors: string[] = [];
    for (const [id, h] of mesh.halfEdges) {
        if (!h.twin) continue;
        const a = index.get(h.twin.vertex), b = index.get(h.vertex);
        if (a === undefined || b === undefined) continue;
        if (h.face || h.twin.face) comp.join(a, b);
        // 36a: a curved edge between two vertices at one point, that leaves
        // them (its midpoint is not at that point), is a closed curve split
        // at a doubled vertex; a closed curve is a self-loop. A curved edge
        // that does not leave its ends' band is a short edge, not a closed
        // one (imported tolerant edges shorter than their vertices'
        // tolerance, ABC 00064735). Each edge once (from its lower-id half).
        if (a === b || h.curve.type === 'line' || h.id > h.twin.id) continue;
        const d = h.vertex.position.distanceTo(h.twin.vertex.position);
        const band = base + (vtol ? Math.max(vtol[a], vtol[b]) : 0);
        if (d <= band && midpoint(mesh, h).distanceTo(h.vertex.position) > band) {
            errors.push(`HalfEdge ${id}: [rule36] a curved edge (${h.curve.type}) runs between two vertices at one point (${h.twin.vertex.id}, ${h.vertex.id}; ${d} apart, band ${band}): a closed curve is a self-loop`);
        }
    }

    // Clusters of vertices of one component within the band of each
    // other, found on a hashed grid of cells four bands wide (the widest
    // band any vertex has): a vertex is compared with those in its cell,
    // and in a neighboring cell only where it lies within a band of the
    // side between them. (A sweep along one axis degenerates on a model
    // whose corners share coordinates, as most do.)
    // The cells are sized by the widest band but the few widest (a
    // tolerant import can carry a handful of vertices a thousand times
    // looser than the rest, and cells that wide put a whole part in one:
    // ABC 00067941 spent minutes per check); a vertex wider than the cells
    // is compared with every vertex instead.
    const cluster = makeUnion(verts.length);
    const bandOf = (i: number): number => base + (vtol ? vtol[i] : 0);
    const join = (i: number, j: number): void => {
        const band = base + (vtol ? Math.max(vtol[i], vtol[j]) : 0);
        if (verts[i].position.distanceTo(verts[j].position) <= band && comp.find(i) === comp.find(j)) cluster.join(i, j);
    };
    let reach = base;
    const wide: number[] = [];
    if (vtol) {
        const sorted = Float64Array.from(vtol).sort();
        const skip = Math.min(WIDE_VERTICES_MAX, Math.floor(verts.length / 16));
        reach = base + Math.max(0, sorted[sorted.length - 1 - skip]);
        for (let i = 0; i < verts.length; i++) if (bandOf(i) > reach) wide.push(i);
    }
    const size = 4 * reach;
    const grid = new Map<number, number[]>();
    const hash = (cx: number, cy: number, cz: number): number =>
        Math.imul(cx | 0, 73856093) ^ Math.imul(cy | 0, 19349663) ^ Math.imul(cz | 0, 83492791);
    const steps = (x: number, c: number): readonly number[] => {
        const f = x - c * size;
        return f < reach ? [0, -1] : f > size - reach ? [0, 1] : [0];
    };
    // A cell lists each component's vertices apart (only one component's
    // are joined), and a vertex at the very point of one already listed,
    // in its band, joins that one and is not listed itself: whatever is
    // near it is near that one. (A ring a file repeats n times puts n
    // vertices at each corner, n² comparisons.)
    const standIn = (i: number, j: number): boolean =>
        verts[i].position.equals(verts[j].position) && (!vtol || vtol[i] === vtol[j]) && comp.find(i) === comp.find(j);
    for (let i = 0; i < verts.length; i++) {
        const p = verts[i].position;
        const cx = Math.floor(p.x / size), cy = Math.floor(p.y / size), cz = Math.floor(p.z / size);
        const mark = Math.imul(comp.find(i) + 1, 0x9e3779b1);
        const k = hash(cx, cy, cz) ^ mark;
        const own = grid.get(k);
        const same = own?.find((j) => standIn(i, j));
        if (same !== undefined) { cluster.join(i, same); continue; }
        for (const dx of steps(p.x, cx)) for (const dy of steps(p.y, cy)) for (const dz of steps(p.z, cz)) {
            const near = grid.get(hash(cx + dx, cy + dy, cz + dz) ^ mark);
            if (!near) continue;
            for (const j of near) join(i, j);
        }
        if (own) own.push(i); else grid.set(k, [i]);
    }
    for (const i of wide) for (let j = 0; j < verts.length; j++) if (j !== i) join(i, j);

    // The layers of a sheet folded shut lie on each other by design
    // (`foldedStacks`); 36b and 36c read every other pair.
    const stacks = foldedStacks(mesh, index, comp.find);
    const stacked = (a: Face, b: Face): boolean => {
        const sa = stacks.get(a);
        return sa !== undefined && sa === stacks.get(b);
    };

    // 36b: faces of one component on the same corners (as clusters), then
    // the same edges, then the same region.
    // The key is a fingerprint of the corners' clusters (count, sum, sum of
    // squares) in the face's component; faces that share one are compared
    // in full, so a collision costs a comparison, never a report.
    const groups = new Map<string, Face[]>();
    const bound = mesh.halfEdges.size;
    for (const face of mesh.faces.values()) {
        const start = face.outerLoop;
        if (!start) continue;
        let count = 0, sum = 0, sumSq = 0;
        for (const root of [start, ...face.innerLoops]) {
            let h: HalfEdge | null = root;
            let steps = 0;
            do {
                const c = cluster.find(index.get(h.vertex) ?? 0);
                count++; sum += c; sumSq += c * c;
                h = h.next;
            } while (h && h !== root && ++steps < bound);
        }
        const key = `${comp.find(index.get(start.vertex) ?? 0)}|${count}|${sum}|${sumSq}`;
        const g = groups.get(key);
        if (g) g.push(face); else groups.set(key, [face]);
    }
    let origin: Vector3 | null = null;
    const reported = new Set<string>();
    for (const faces of groups.values()) {
        if (faces.length < 2) continue;
        for (let a = 0; a < faces.length; a++) {
            for (let b = a + 1; b < faces.length; b++) {
                if (stacked(faces[a], faces[b])) continue;
                if (!sameBoundary(mesh, faces[a], faces[b], index, cluster.find, base)) continue;
                origin ??= meshCenter(verts);
                const why = sameRegion(mesh, faces[a], faces[b], origin, scale);
                if (!why) continue;
                errors.push(`Faces ${faces[a].id} and ${faces[b].id}: [rule36] coincident in one shell (${why})`);
                pairs?.push([faces[a].id, faces[b].id]);
                reported.add(pairKey(faces[a], faces[b]));
            }
        }
    }

    // 36c: flat faces of one component overlapping in one plane.
    if (!opts?.flatOverlap) return errors;
    const vband = (v: Vertex): number => base + (vtol ? vtol[index.get(v) ?? 0] : 0);
    const flats: FlatFace[] = [];
    for (const face of mesh.faces.values()) {
        if (!face.outerLoop || !mayLieFlat(face)) continue;
        const flat = flatFace(mesh, face, vband);
        if (flat) flats.push(flat);
    }
    const weld = relativeCoincidenceTolerance(scale);
    const compOf = (f: FlatFace): number => comp.find(index.get(f.face.outerLoop!.vertex) ?? 0);
    const boundaries = new Map<FlatFace, FlatBoundary>();
    const boundaryOf = (f: FlatFace): FlatBoundary => {
        let fb = boundaries.get(f);
        if (!fb) boundaries.set(f, fb = flatBoundary(mesh, f.face, vband));
        return fb;
    };
    for (const [a, b] of coplanarCandidates(flats, reach, coord, (a, b) => compOf(a) === compOf(b))) {
        if (reported.has(pairKey(a.face, b.face)) || stacked(a.face, b.face)) continue;
        const ab = boundaryOf(a), bb = boundaryOf(b);
        if (!onPlaneOf(a, ab, ab) || !onPlaneOf(b, bb, bb) || !onPlaneOf(a, ab, bb) || !onPlaneOf(b, bb, ab)) continue;
        const shared = sharedArea(a, ab, bb);
        const edgeBar = Math.max(ab.band, bb.band, weld) * (ab.perimeter + bb.perimeter) / 2;
        if (!(shared > edgeBar)) continue;
        const areaA = flatArea(a, ab), areaB = flatArea(b, bb);
        if (!(shared > OVERLAP_REL * Math.min(areaA, areaB))) continue;
        const facing = a.normal.dot(b.normal) < 0 ? 'facing each other' : 'facing the same way';
        errors.push(`Faces ${a.face.id} and ${b.face.id}: [rule36] overlap in one plane in one shell, ${facing} (shared area ${shared} of ${areaA} and ${areaB})`);
    }
    return errors;
}

/**
 * Faces of a sheet folded shut, keyed to their stack: the faces of an
 * open (an edge of the component has a face on one side only), paper-like
 * (every face flat, `isFlat`, every edge straight) component, joined across each
 * edge at which the sheet is folded shut (its two faces' normals opposite
 * to within {@link FOLD_FLAT_ANGLE}: a crease at ±180°, ADR-123), that
 * Fold folded (a crease with fold steps, `HalfEdge.foldSteps`, at any
 * angle: a strip rolled round until it lies on itself), or left flat
 * (normals the same to within it: a crease at 0°, a FOLD file's `F` edge,
 * or an edge splitting a panel), in a stack that holds at least one fold
 * (shut or Fold's). Faces of one stack lie on each other by design: the
 * layers of a sheet folded flat, which has no inside, so not a shell that
 * is no surface. (A layer split by a flat edge, as a FOLD file
 * triangulates its panels, is one layer: Rabbit Ear's triangle-strip-2,
 * 2026-12-11.) (A
 * sheet's panels crossing each other, Fold's `contact: 'pass'`, is not
 * checked either.) A closed shell (a sheet closed on itself), an open one
 * with a curved face or edge (the band walls rule 36 was written for), and
 * faces lying on each other with no such fold between them (a wall pushed
 * onto the wall beside it) are still read.
 */
function foldedStacks(mesh: HalfEdgeMesh, index: Map<Vertex, number>, find: (i: number) => number): Map<Face, Face> {
    const rootOf = (v: Vertex): number => find(index.get(v) ?? 0);
    const open = new Set<number>();
    const notPaper = new Set<number>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.face) continue;
        if (h.curve.type !== 'line') notPaper.add(rootOf(h.vertex));
        if (h.twin && !h.twin.face) open.add(rootOf(h.vertex));
    }
    for (const face of mesh.faces.values()) {
        if (face.outerLoop && !isFlat(face)) notPaper.add(rootOf(face.outerLoop.vertex));
    }
    for (const root of notPaper) open.delete(root);
    const stacks = new Map<Face, Face>();
    if (open.size === 0) return stacks;

    const normals = new Map<Face, Vector3>();
    const normalOf = (face: Face): Vector3 => {
        let n = normals.get(face);
        if (!n) normals.set(face, n = newellNormal(mesh, face.outerLoop!));
        return n;
    };
    const parent = new Map<Face, Face>();
    const top = (f: Face): Face => {
        let r = f;
        while (parent.get(r) !== r) r = parent.get(r)!;
        return r;
    };
    const flat = libm.cos(FOLD_FLAT_ANGLE);
    const foldAt: Face[] = [];
    for (const h of mesh.halfEdges.values()) {
        const f = h.face, g = h.twin?.face;
        if (!f || !g || f === g || !f.outerLoop || !g.outerLoop || !open.has(rootOf(h.vertex))) continue;
        if (!parent.has(f)) parent.set(f, f);
        if (!parent.has(g)) parent.set(g, g);
        // Shut, or folded by Fold (its steps recorded): a strip rolled
        // round onto itself, a tube closed by a flap laid over its first
        // panel, lies on itself through creases folded short of shut.
        // Flat creases join a stack's layers only where it holds a fold.
        const cos = normalOf(f).dot(normalOf(g));
        const folded = cos < -flat || (h.foldSteps?.length ?? 0) > 0;
        if (folded) foldAt.push(f);
        if (folded || cos > flat) {
            const rf = top(f), rg = top(g);
            if (rf !== rg) parent.set(rf, rg);
        }
    }
    // A stack holds a fold: faces joined across flat creases only are one
    // plane's region with no fold, and lie on each other by no design.
    const foldedRoots = new Set(foldAt.map(top));
    for (const f of parent.keys()) {
        const r = top(f);
        if (foldedRoots.has(r)) stacks.set(f, r);
    }
    return stacks;
}

/**
 * A face loop's unit normal (Newell, its corners: the loop is
 * straight-edged). A loop that does not close (rules 1 and 2 report it)
 * is read as far as it runs.
 */
function newellNormal(mesh: HalfEdgeMesh, root: HalfEdge): Vector3 {
    const n = new Vector3();
    const bound = mesh.halfEdges.size;
    let h: HalfEdge = root;
    for (let steps = 0; steps < bound; steps++) {
        const next = h.next;
        if (!next) break;
        const p = h.vertex.position, q = next.vertex.position;
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
        h = next;
        if (h === root) break;
    }
    return n.normalize();
}

/**
 * Whether a face's surface may be a plane: a flat face, a ruled chain, or
 * a ruled face of two straight rails (an extrude's walls and caps are
 * ruled). A face of straight rails is flat only when its corners are
 * in one plane: a candidate's own boundary is read for that.
 */
function isFlat(face: Face): boolean {
    const s = face.surface;
    if (s.kind === 'planar' || isRuledChain(s)) return true;
    if (!hasRails(s)) return false;
    // Straight rails: flat when the corners are in one plane, which a
    // candidate pair reads off its own boundary (`onPlaneOf`). Curved
    // rails: 36c reads them too (`mayLieFlat`); a paper sheet does not.
    return s.railA.curve.type === 'line' && s.railB.curve.type === 'line';
}

/**
 * Rule 36c's candidates: {@link isFlat}, and a ruled face of curved rails,
 * which is flat where its two rails lie in one plane (the wall an extrude
 * sweeps along an arc's own plane: a concave corner round pushed across
 * the floor it stands on, ABC 00063586). Each candidate's sampled boundary
 * is held to its plane (`onPlaneOf`), so a curved one drops out there.
 */
function mayLieFlat(face: Face): boolean {
    return isFlat(face) || hasRails(face.surface);
}

/** Rule 36c's bar on a shared area, relative to the smaller face. */
const OVERLAP_REL = APPROXIMATION_REL;

/** Points a curved edge of a flat face is read at (both ends included). */
const CURVE_SAMPLES = 9;

/** An unordered key for a face pair. */
function pairKey(a: Face, b: Face): string {
    return a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
}

/** A flat face read for rule 36c: its plane and box, off its outer loop. */
interface FlatFace {
    readonly face: Face;
    /** Unit normal (Newell, outer loop). */
    readonly normal: Vector3;
    /** A point of the plane: the outer loop's mean. */
    readonly at: Vector3;
    /** The widest band of the outer loop's corners and edges. */
    readonly band: number;
    /** The axis the plane's 2-D frame drops (the normal's largest). */
    readonly axis: 0 | 1 | 2;
    readonly lo: Vector3;
    readonly hi: Vector3;
}

/** A flat face's boundary, read only for a candidate pair. */
interface FlatBoundary {
    /** Every loop, outer first, as points (curved edges sampled). */
    readonly loops: readonly (readonly Vector3[])[];
    /** Every boundary point, each with its band. */
    readonly points: readonly Vector3[];
    readonly bands: readonly number[];
    readonly band: number;
    readonly perimeter: number;
}

/** The points a half-edge contributes to its loop: its origin, and its samples. */
function runOf(mesh: HalfEdgeMesh, h: HalfEdge): readonly Vector3[] {
    return h.curve.type === 'line' ? [h.twin!.vertex.position] : sampleHalfEdgeUniform(h, CURVE_SAMPLES, mesh).slice(0, -1);
}

/** A flat face's plane and box; `null` without area. */
function flatFace(mesh: HalfEdgeMesh, face: Face, vband: (v: Vertex) => number): FlatFace | null {
    const root = face.outerLoop!;
    const bound = mesh.halfEdges.size;
    const normal = new Vector3(), at = new Vector3();
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    let band = 0, count = 0;
    let first: Vector3 | null = null, prev: Vector3 | null = null;
    const add = (q: Vector3): void => {
        if (prev) {
            normal.x += (prev.y - q.y) * (prev.z + q.z);
            normal.y += (prev.z - q.z) * (prev.x + q.x);
            normal.z += (prev.x - q.x) * (prev.y + q.y);
        } else first = q;
        prev = q;
        at.add(q); lo.min(q); hi.max(q); count++;
    };
    let h: HalfEdge | null = root;
    let steps = 0;
    do {
        if (!h.twin) return null;
        band = Math.max(band, vband(h.vertex) + edgeTolerance(h));
        if (h.curve.type === 'line') add(h.twin.vertex.position);
        else for (const q of runOf(mesh, h)) add(q);
        h = h.next;
    } while (h && h !== root && ++steps < bound);
    if (count < 3) return null;
    add(first!);
    count--; at.sub(first!);
    if (!(normal.lengthSq() > 0)) return null;
    normal.normalize();
    at.divideScalar(count);
    const ax = Math.abs(normal.x), ay = Math.abs(normal.y), az = Math.abs(normal.z);
    const axis: 0 | 1 | 2 = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    return { face, normal, at, band, axis, lo, hi };
}

/** A flat face's loops as points, each with its band. */
function flatBoundary(mesh: HalfEdgeMesh, face: Face, vband: (v: Vertex) => number): FlatBoundary {
    const loops: Vector3[][] = [];
    const points: Vector3[] = [];
    const bands: number[] = [];
    let band = 0, perimeter = 0;
    const bound = mesh.halfEdges.size;
    for (const root of [face.outerLoop!, ...face.innerLoops]) {
        const loop: Vector3[] = [];
        let h: HalfEdge | null = root;
        let steps = 0;
        do {
            if (!h.twin) break;
            const b = Math.max(vband(h.twin.vertex), vband(h.vertex)) + edgeTolerance(h);
            const run = runOf(mesh, h);
            for (const q of run) { loop.push(q); points.push(q); bands.push(b); }
            band = Math.max(band, b);
            h = h.next;
        } while (h && h !== root && ++steps < bound);
        for (let i = 0; i < loop.length; i++) perimeter += loop[i].distanceTo(loop[(i + 1) % loop.length]);
        if (loop.length >= 3) loops.push(loop);
    }
    return { loops, points, bands, band, perimeter };
}

/** A flat face's area, from its triangulation. */
function flatArea(f: FlatFace, fb: FlatBoundary): number {
    return triangles(fb, f.axis).reduce((s, t) => s + Math.abs(triArea(t)), 0)
        / Math.abs(f.axis === 0 ? f.normal.x : f.axis === 1 ? f.normal.y : f.normal.z);
}

/** Whether every boundary point of `b` lies within its band of `a`'s plane. */
function onPlaneOf(a: FlatFace, ab: FlatBoundary, bb: FlatBoundary): boolean {
    const d = a.normal.dot(a.at);
    for (let i = 0; i < bb.points.length; i++) {
        if (Math.abs(a.normal.dot(bb.points[i]) - d) > Math.max(bb.bands[i], ab.band)) return false;
    }
    return true;
}

type Tri = readonly [number, number, number, number, number, number];

/** `f`'s region as triangles in the 2-D frame that drops `axis`. */
function triangles(f: FlatBoundary, axis: 0 | 1 | 2): Tri[] {
    const u = axis === 0 ? 'y' : axis === 1 ? 'z' : 'x';
    const v = axis === 0 ? 'z' : axis === 1 ? 'x' : 'y';
    const flatXY: number[] = [];
    const holes: number[] = [];
    f.loops.forEach((loop, i) => {
        if (i > 0) holes.push(flatXY.length / 2);
        for (const p of loop) flatXY.push(p[u], p[v]);
    });
    const ids = earcut(flatXY, holes);
    const out: Tri[] = [];
    for (let i = 0; i < ids.length; i += 3) {
        const [a, b, c] = [ids[i], ids[i + 1], ids[i + 2]];
        out.push([flatXY[2 * a], flatXY[2 * a + 1], flatXY[2 * b], flatXY[2 * b + 1], flatXY[2 * c], flatXY[2 * c + 1]]);
    }
    return out;
}

function triArea(t: Tri): number {
    return 0.5 * ((t[2] - t[0]) * (t[5] - t[1]) - (t[4] - t[0]) * (t[3] - t[1]));
}

/**
 * The area `a` and `b` share, in `a`'s frame: the sum of their
 * triangles' pairwise intersections (each convex, so a clip).
 */
function sharedArea(a: FlatFace, ab: FlatBoundary, bb: FlatBoundary): number {
    const ta = triangles(ab, a.axis), tb = triangles(bb, a.axis);
    const box = (t: Tri): [number, number, number, number] => [
        Math.min(t[0], t[2], t[4]), Math.min(t[1], t[3], t[5]), Math.max(t[0], t[2], t[4]), Math.max(t[1], t[3], t[5]),
    ];
    const boxes = tb.map(box);
    let sum = 0;
    for (const t of ta) {
        const [x0, y0, x1, y1] = box(t);
        for (let j = 0; j < tb.length; j++) {
            const [u0, v0, u1, v1] = boxes[j];
            if (u0 >= x1 || u1 <= x0 || v0 >= y1 || v1 <= y0) continue;
            sum += clipArea(t, tb[j]);
        }
    }
    // Scale back from the dropped-axis frame to the plane.
    const n = a.normal;
    return sum / Math.abs(a.axis === 0 ? n.x : a.axis === 1 ? n.y : n.z);
}

/** The area two triangles share (Sutherland–Hodgman). */
function clipArea(s: Tri, c: Tri): number {
    let poly: number[] = [...s];
    const ccw = triArea(c) > 0;
    for (let e = 0; e < 3 && poly.length >= 6; e++) {
        const ax = c[2 * e], ay = c[2 * e + 1];
        const bx = c[(2 * e + 2) % 6], by = c[(2 * e + 3) % 6];
        const side = (x: number, y: number): number => {
            const k = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
            return ccw ? k : -k;
        };
        const next: number[] = [];
        const m = poly.length / 2;
        for (let i = 0; i < m; i++) {
            const px = poly[2 * i], py = poly[2 * i + 1];
            const qx = poly[(2 * i + 2) % poly.length], qy = poly[(2 * i + 3) % poly.length];
            const sp = side(px, py), sq = side(qx, qy);
            if (sp >= 0) next.push(px, py);
            if ((sp >= 0) !== (sq >= 0)) {
                const t = sp / (sp - sq);
                next.push(px + t * (qx - px), py + t * (qy - py));
            }
        }
        poly = next;
    }
    let area = 0;
    const m = poly.length / 2;
    for (let i = 0; i < m; i++) {
        const j = (i + 1) % m;
        area += poly[2 * i] * poly[2 * j + 1] - poly[2 * j] * poly[2 * i + 1];
    }
    return Math.abs(area) / 2;
}

/**
 * Pairs of flat faces whose planes may be one and whose boxes overlap.
 * Faces are filed by the plane's line (the normal up to sign, in cells
 * of `DIRECTION_CELL`) and its distance from the origin (cells four
 * reaches and the normals' slack wide); a value near a cell's side is
 * also looked up in the next cell, so no pair within the bands is
 * missed. Within a cell, a sweep along one axis in the plane pairs only
 * faces whose boxes share area (a flat floor of many faces stays near
 * linear) and that `together` keeps (one component); each pair is then
 * read in full.
 */
function coplanarCandidates(
    flats: readonly FlatFace[], reach: number, coord: number, together: (a: FlatFace, b: FlatFace) => boolean,
): [FlatFace, FlatFace][] {
    const slack = DIRECTION_CELL / 4;
    const dReach = reach + 2 * slack * coord;
    const dCell = 4 * dReach;
    // Cells centered on their values (a normal's components are mostly 0
    // and ±1, which then sit mid-cell).
    const cells = (x: number, cell: number, near: number): readonly number[] => {
        const c = Math.round(x / cell), f = x - c * cell;
        return f < near - cell / 2 ? [c, c - 1] : f > cell / 2 - near ? [c, c + 1] : [c];
    };
    /** The face's own cell, and every cell a face in its plane may be filed in. */
    // A cell's key: a hash of its four indices (two cells on one key are
    // swept together, which costs comparisons, never a report).
    const cellKey = (cx: number, cy: number, cz: number, cd: number): number =>
        (Math.imul(cx | 0, 73856093) ^ Math.imul(cy | 0, 19349663) ^ Math.imul(cz | 0, 83492791) ^ Math.imul(cd | 0, 2654435761 | 0)) >>> 0;
    const keysOf = (f: FlatFace): { home: number; probes: number[] } => {
        const n = f.normal;
        const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
        const top = Math.max(ax, ay, az);
        const second = ax === top ? Math.max(ay, az) : ay === top ? Math.max(ax, az) : Math.max(ax, ay);
        // Up to sign: its largest component positive; where two tie, either sign.
        const k0 = (f.axis === 0 ? n.x : f.axis === 1 ? n.y : n.z) >= 0 ? 1 : -1;
        let home = 0;
        const probes: number[] = [];
        for (const k of top - second < 2 * slack ? [k0, -k0] : [k0]) {
            const nx = n.x * k, ny = n.y * k, nz = n.z * k;
            const d = k * n.dot(f.at);
            const ix = cells(nx, DIRECTION_CELL, slack), iy = cells(ny, DIRECTION_CELL, slack);
            const iz = cells(nz, DIRECTION_CELL, slack), id = cells(d, dCell, dReach);
            if (k === k0) home = cellKey(ix[0], iy[0], iz[0], id[0]);
            for (const cx of ix) for (const cy of iy) for (const cz of iz) for (const cd of id) {
                const key = cellKey(cx, cy, cz, cd);
                if (!probes.includes(key)) probes.push(key);
            }
        }
        return { home, probes };
    };
    const lo = flats.map((f) => f.lo), hi = flats.map((f) => f.hi);
    const keys = flats.map(keysOf);
    const groups = new Map<number, number[]>();
    for (let i = 0; i < flats.length; i++) {
        const g = groups.get(keys[i].home);
        if (g) g.push(i); else groups.set(keys[i].home, [i]);
    }
    // Each group sorted along an axis in its plane, with its widest member.
    const sweep = new Map<number, { axis: 'x' | 'y' | 'z'; order: number[]; mins: number[]; widest: number }>();
    for (const [key, g] of groups) {
        const axis = (['y', 'z', 'x'] as const)[flats[g[0]].axis];
        const order = [...g].sort((a, b) => lo[a][axis] - lo[b][axis]);
        // A loop, not a spread: one plane can hold most of a large model's faces.
        let widest = -Infinity;
        for (const i of order) widest = Math.max(widest, hi[i][axis] - lo[i][axis]);
        sweep.set(key, { axis, order, mins: order.map((i) => lo[i][axis]), widest });
    }
    // Boxes that share area: they meet within the band on every axis, and
    // overlap by more than it on two (faces in one plane that only share
    // an edge meet on a line).
    const overlap = (i: number, j: number): boolean => {
        const band = Math.max(flats[i].band, flats[j].band);
        const ox = Math.min(hi[i].x, hi[j].x) - Math.max(lo[i].x, lo[j].x);
        const oy = Math.min(hi[i].y, hi[j].y) - Math.max(lo[i].y, lo[j].y);
        const oz = Math.min(hi[i].z, hi[j].z) - Math.max(lo[i].z, lo[j].z);
        if (ox < -band || oy < -band || oz < -band) return false;
        return (ox > band ? 1 : 0) + (oy > band ? 1 : 0) + (oz > band ? 1 : 0) >= 2;
    };
    const out: [FlatFace, FlatFace][] = [];
    const take = (i: number, j: number): void => {
        if (overlap(i, j) && together(flats[i], flats[j])) out.push([flats[i], flats[j]]);
    };
    // Within a cell: each face against those after it in the sweep whose
    // boxes start before its own ends.
    for (const { axis, order } of sweep.values()) {
        for (let t = 0; t < order.length; t++) {
            const i = order[t], end = hi[i][axis];
            for (let u = t + 1; u < order.length && lo[order[u]][axis] < end; u++) take(i, order[u]);
        }
    }
    // Across cells (a value near a cell's side): each pair once.
    const across = new Set<string>();
    for (let i = 0; i < flats.length; i++) {
        for (const key of keys[i].probes) {
            if (key === keys[i].home) continue;
            const s = sweep.get(key);
            if (!s) continue;
            const { axis, order, mins, widest } = s;
            // First member whose box may reach this face's: min > lo − widest.
            let a = 0, b = order.length;
            const from = lo[i][axis] - widest;
            while (a < b) { const m = (a + b) >> 1; if (mins[m] < from) a = m + 1; else b = m; }
            for (let t = a; t < order.length && mins[t] < hi[i][axis]; t++) {
                const j = order[t];
                const pk = i < j ? `${i},${j}` : `${j},${i}`;
                if (across.has(pk)) continue;
                across.add(pk);
                take(Math.min(i, j), Math.max(i, j));
            }
        }
    }
    return out;
}

/** Rule 36c's cell on a normal's components. */
const DIRECTION_CELL = COPLANAR_DIRECTION_CELL;

/** The center of the vertices' box: the moments' origin. */
function meshCenter(verts: readonly Vertex[]): Vector3 {
    const lo = verts[0].position.clone(), hi = verts[0].position.clone();
    for (const v of verts) { lo.min(v.position); hi.max(v.position); }
    return lo.add(hi).multiplyScalar(0.5);
}

/** A half-edge's midpoint on its curve. */
function midpoint(mesh: HalfEdgeMesh, h: HalfEdge): Vector3 {
    if (h.curve.type === 'line' && h.twin) return h.twin.vertex.position.clone().add(h.vertex.position).multiplyScalar(0.5);
    return sampleHalfEdgeUniform(h, 3, mesh)[1];
}

/**
 * Whether every half-edge of `fa`'s loops has a partner among `fb`'s:
 * the same two end clusters (either way round) and the same midpoint,
 * within the band widened by the two edges' tolerances.
 */
function sameBoundary(
    mesh: HalfEdgeMesh, fa: Face, fb: Face,
    index: ReadonlyMap<Vertex, number>, find: (i: number) => number, base: number,
): boolean {
    const ends = (h: HalfEdge): string => {
        const x = find(index.get(h.vertex) ?? 0), y = find(h.twin ? index.get(h.twin.vertex) ?? 0 : 0);
        return x < y ? `${x},${y}` : `${y},${x}`;
    };
    const la = mesh.getFaceHalfEdges(fa, 'all'), lb = mesh.getFaceHalfEdges(fb, 'all');
    if (la.length !== lb.length) return false;
    const pool = new Map<string, HalfEdge[]>();
    for (const h of lb) {
        const k = ends(h);
        const list = pool.get(k);
        if (list) list.push(h); else pool.set(k, [h]);
    }
    for (const h of la) {
        const list = pool.get(ends(h));
        if (!list || list.length === 0) return false;
        const m = midpoint(mesh, h);
        const at = list.findIndex((g) => m.distanceTo(midpoint(mesh, g)) <= base + Math.max(edgeTolerance(h), edgeTolerance(g)));
        if (at < 0) return false;
        list.splice(at, 1);
    }
    return true;
}

/**
 * Why `fa` and `fb` are one region (their areas and centroids agree), or
 * `null`. Faces of no area are rule 34's.
 */
function sameRegion(mesh: HalfEdgeMesh, fa: Face, fb: Face, origin: Vector3, scale: number): string | null {
    const ma = computeFaceMoments(mesh, fa, origin), mb = computeFaceMoments(mesh, fb, origin);
    const aa = Math.abs(ma[M_AREA]), ab = Math.abs(mb[M_AREA]);
    const area = Math.max(aa, ab);
    if (!(area > 0) || !Number.isFinite(area)) return null;
    if (Math.abs(aa - ab) > MOMENT_MATCH_REL * area) return null;
    const ca = new Vector3(ma[M_AREA_P], ma[M_AREA_P + 1], ma[M_AREA_P + 2]).divideScalar(ma[M_AREA]);
    const cb = new Vector3(mb[M_AREA_P], mb[M_AREA_P + 1], mb[M_AREA_P + 2]).divideScalar(mb[M_AREA]);
    const d = ca.distanceTo(cb);
    if (!(d <= MOMENT_MATCH_REL * Math.max(Math.sqrt(area), scale * FLOAT64_EPSILON))) return null;
    return `area ${aa}, centroids ${d} apart`;
}

/**
 * Rule 36b's coincident face pairs, by face id (structured,
 * not parsed from the messages).
 * @internal
 */
export function coincidentFacePairs(mesh: HalfEdgeMesh): [string, string][] {
    const pairs: [string, string][] = [];
    checkCoincidentFaces(mesh, undefined, pairs);
    return pairs;
}

/** @internal */
export const COINCIDENT_FACES_IMPL: CoincidentFacesImpl = { checkCoincidentFaces, coincidentFacePairs };

registerCoincidentFacesImpl(COINCIDENT_FACES_IMPL);
