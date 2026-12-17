/**
 * What the BSP Boolean does when it could not make a closed result from
 * operands that are not one clean solid each (Thingi10K, 2026-11-19).
 *
 * The BSP engine classifies each operand's polygons by the other's tree,
 * which is sound only when each operand bounds its volume once. A mesh
 * read from a file often does not:
 *
 * - **Shells that overlap.** A model written as several closed parts that
 *   run into each other, or one part inside another (Thingi10K 61201,
 *   1017019, 521599). Each part is a closed solid, but a point inside two
 *   of them is inside "twice", and the cut leaves holes where the parts
 *   cross. The parts are united first (by this engine, a cluster of
 *   overlapping parts at a time) and the Boolean is run again on the
 *   union, which is what the model means. Where the unions themselves
 *   fail (many parts crossing at small angles, 1017019's rails), a
 *   difference or intersection is run on each part alone and the
 *   results held together, as it distributes over the union.
 * - **A surface that crosses or folds onto itself.** One closed shell whose
 *   faces pass through each other (a mesh repaired badly, two parts
 *   stitched into one shell), or whose flat faces overlap in one plane
 *   (rule 36c). It bounds no one volume a cut could be taken from. The
 *   Boolean is refused as `invalid-operand`, with that reason, instead of
 *   the numerical failure it was reported as.
 *
 * - **Faces a few millionths of the part across** (a sliver of a mesh read
 *   from a file). The scaled band (`BooleanScale.ts`) can leave a crack
 *   at one; the Boolean is run once more at the approximation band
 *   (`approximationBandFor`, passed to the run), the resolution the kernel's approximations
 *   are stated to.
 *
 * Only a result the engine has already refused comes here, so an operand
 * that cuts cleanly costs nothing more.
 */
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { findSolidShells, meshUnionOfParts, solidShellsKeepingIds } from '../half-edge/DisjointShells';
import type { BspPolygon } from './BspTree';
import { tessellateMeshForBsp } from './TessellationGateway';
import { approximationBandFor, booleanChord, rigidSpan, type BooleanBand } from './BooleanScale';
import type { BooleanResult } from './MeshBoolean';
import type { BooleanOp } from './Recombine';
import type { TrimmedRailRefitReport } from './TrimmedRailRefit';
import type { Writable } from '../math/Writable';
import { toleranceContext } from '../ToleranceContext';
import { validateMesh } from '../half-edge/MeshValidator';
import { overlapsItself, surfaceCrossesItself } from '../half-edge/SurfaceSelfCrossing';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { contextLinearTolerance } from '../math/ScaleRelativeTolerance';

/**
 * One run of the BSP engine: the caller's Boolean (`asked`), or a union of an operand's shells.
 * @internal
 */
export type BspRun = (a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp, asked: boolean, band?: BooleanBand, reversed?: boolean) => BooleanResult;

/**
 * The detail of the refusal for an operand whose surface crosses itself.
 * @internal
 */
export const SELF_CROSSING_DETAIL =
    'This solid\'s surface passes through or folds onto itself, so it does not bound one volume and cannot be cut. ' +
    'Repair the model where its faces cross or overlap and try again.';

/**
 * The detail of the refusal for an operand with an edge shorter than its
 * linear tolerance.
 * @internal
 */
export const SUB_TOLERANCE_DETAIL =
    'One of these solids has an edge shorter than the kernel can tell apart at this size (a face moved by less than ' +
    'the tolerance), so the solids could not be combined and the model was left unchanged. ' +
    'Move that face by more, or back to where it was, and try again.';

/**
 * The BSP engine on `a` and `b`, and when it refuses with a numerical
 * failure, again on operands whose overlapping or touching shells are
 * united, then (a difference or intersection) shell by shell, then at the
 * approximation band, then with its trees built in another order; a
 * refusal naming an operand whose surface crosses itself first.
 *
 * `report` is the curved re-fit's report the caller's runs write
 * (`refitReport`): each run overwrites it, so the shell-by-shell retry,
 * which keeps the results of several runs, writes into it what all of
 * them left.
 * @internal
 */
export function bspWithOperandRepair(a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp, run: BspRun, report?: TrimmedRailRefitReport): BooleanResult {
    const first = run(a, b, op, true);
    if (first.ok || first.reason !== 'numerical-failure') return first;
    const refused = { ok: false as const, reason: 'invalid-operand' as const, detail: SELF_CROSSING_DETAIL };
    // A few shells are united first: the union can clean a shell's small fold (Thingi10K 100075). Many are
    // united only when no shell crosses or folds onto itself, which would stay broken in any union.
    const few = shellCount(a) + shellCount(b) <= FEW_SHELLS;
    if (!few && (shellCrossesItself(a) || shellCrossesItself(b))) return refused;
    const ua = unitedShells(a, run);
    const ub = unitedShells(b, run);
    if (ua || ub) {
        const again = run(ua ?? a, ub ?? b, op, true);
        if (again.ok || again.reason !== 'numerical-failure') return again;
    }
    if (few && (shellCrossesItself(a) || shellCrossesItself(b))) return refused;
    // A cut is the union of each shell's own cut: once more shell by shell, with no union at all.
    const byShell = op === 'union' ? null : shellByShell(a, b, op, run, report);
    if (byShell) return byShell;
    // Faces a few millionths of the part across crack at the scaled band: once more at the approximation band.
    const coarse = run(ua ?? a, ub ?? b, op, true, approximationBandFor([ua ?? a, ub ?? b]));
    if (coarse.ok) return coarse;
    // Each tree node splits on its first polygon, so the trees, and where
    // their rounding falls, follow the order of the faces: a cut that one
    // tree leaves open another can close (Thingi10K 110356, a pocket under
    // a base read inside). Once more with each tree built from its
    // polygons in reverse; the result is checked as any other.
    const reversed = run(ua ?? a, ub ?? b, op, true, undefined, true);
    if (reversed.ok) return reversed;
    // Two other trees that both keep nothing are believed over the first's open soup (Thingi10K 1017019: a
    // rail inside the cutter, one sliver of the cutter's face read inside the rail where its facets' planes
    // run 0.01 mm apart).
    if (coarse.reason === 'empty-result' && reversed.reason === 'empty-result') return reversed;
    // An operand with an edge shorter than its linear tolerance (a curved
    // face pushed out by a millionth of the part, its walls that wide)
    // holds a feature the engines cannot tell from none: where its seams
    // run within that of the other operand's faces, neither closes the
    // result. That is the answer, not a numerical failure. Only such an
    // edge on the other operand's surface counts: an imported part's short
    // edges away from the cut (ABC 00068663) say nothing of why it failed.
    return subToleranceEdgeOn(a, b) || subToleranceEdgeOn(b, a)
        ? { ok: false, reason: 'unsupported-input', detail: SUB_TOLERANCE_DETAIL }
        : first;
}

/**
 * A difference or intersection of `a` and `b` run on each closed shell of
 * `a` alone, the results held in one mesh; `null` when `a` is one shell
 * (or carries open geometry) or a shell's Boolean fails.
 *
 * Both distribute over a union: `(S1 ∪ S2) − B` is `(S1 − B) ∪ (S2 − B)`,
 * so the shells need not be united to be cut. A shell `b`'s box does not
 * meet is not cut: a difference keeps it as it is and an intersection
 * drops it, with no Boolean run. The results may overlap each other as
 * the shells did, as a composed cut leaves the parts it does not reach
 * (`OverlappingShells.overlappingParts`).
 *
 * Uniting the shells first can fail where many of them cross. Where two
 * shells' flat faces cross at a small angle the band reads a strip about
 * band / angle wide as lying on both planes (Thingi10K 1017019: rail tops
 * 0.02° apart, a strip 3 mm wide at the 1e-6 band), and each union of such
 * shells leaves slivers there. After a few dozen unions a merged face's
 * outline crosses itself, its triangulation no longer covers it, and every
 * Boolean on the union after that is open.
 *
 * Each shell's run overwrites `report`; it is left holding the sum of the
 * runs whose results are kept. With only the last shell's, a curved wall
 * an earlier shell's re-fit left as facets went unread, and a push into a
 * cylinder that fell back to the carve committed it as flat strips, one of
 * them a twisted quad (fuzz hunt 472692e461).
 */
function shellByShell(a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp, run: BspRun, report?: TrimmedRailRefitReport): BooleanResult | null {
    const { solids, hasSketch } = findSolidShells(a);
    if (hasSketch || solids.length < 2) return null;
    const reach = meshBox(b);
    const parts: HalfEdgeMesh[] = [];
    let empty: BooleanResult | null = null;
    const kept: TrimmedRailRefitReport[] = [];
    for (const shell of solidShellsKeepingIds(a, solids)) {
        if (!boxesMeet(meshBox(shell), reach)) {
            if (op === 'difference') parts.push(shell);
            continue;
        }
        const r = bspWithOperandRepair(shell, b, op, run, report);
        if (r.ok) {
            parts.push(r.mesh);
            if (report) kept.push(reportCopy(report));
        }
        // Nothing of the shell left by a difference: it must lie in `b`'s box.
        else if (r.reason === 'empty-result' && (op !== 'difference' || boxInside(meshBox(shell), reach))) empty = r;
        else return null;
    }
    // Nothing kept: what each shell's Boolean said (a difference keeps every shell it does not reach).
    if (parts.length === 0) return empty;
    const mesh = meshUnionOfParts(parts[0], parts.slice(1));
    if (!validAtBand(mesh)) return null;
    if (report) sumReports(report as Writable<TrimmedRailRefitReport>, kept);
    return { ok: true, mesh };
}

/** What `report` holds now, apart from the runs that write it later. */
function reportCopy(report: TrimmedRailRefitReport): TrimmedRailRefitReport {
    return {
        ...report,
        refitted: [...report.refitted],
        bailed: [...report.bailed],
        ...(report.chords ? { chords: [...report.chords] } : {}),
    };
}

/** Write into `report` what the runs `parts` left between them. */
function sumReports(report: Writable<TrimmedRailRefitReport>, parts: readonly TrimmedRailRefitReport[]): void {
    const chords = parts.flatMap((p) => p.chords ?? []);
    report.refitted = parts.flatMap((p) => p.refitted);
    report.bailed = parts.flatMap((p) => p.bailed);
    report.maxSnap = Math.max(0, ...parts.map((p) => p.maxSnap));
    report.curvedFacetCount = parts.reduce((n, p) => n + p.curvedFacetCount, 0);
    report.stillFacetedCount = parts.reduce((n, p) => n + p.stillFacetedCount, 0);
    if (chords.length > 0) report.chords = chords;
    else delete report.chords;
}

/**
 * Whether `mesh` validates as a closed solid with the weld at the band.
 * Each shell's Boolean was checked at its own operation's weld, which can
 * pass a sliver of a face whose sides cross (Thingi10K 53449: rule 8g at a
 * 2e-4 weld, not at 1e-6). A result this fallback assembles is returned
 * only when it holds at the finest weld a reader may check it at.
 */
function validAtBand(mesh: HalfEdgeMesh): boolean {
    return toleranceContext.withLinear(Math.min(toleranceContext.linear, booleanChord()),
        () => validateMesh(mesh, '+1', { expectClosed: true }).length === 0);
}

/** The box of every vertex of `mesh`. */
function meshBox(mesh: HalfEdgeMesh): Box {
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const v of mesh.vertices.values()) {
        const p = [v.position.x, v.position.y, v.position.z];
        for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
    }
    return { min, max };
}

/** How far from the other operand's surface, in its linear tolerances, a short edge counts as on it. */
const SUB_TOLERANCE_REACH = 4;

/**
 * Whether `mesh` has an edge between two vertices closer than its linear
 * tolerance (`LINEAR_REL` of its {@link rigidSpan}, the same in every
 * frame) lying on `other`'s
 * surface: its midpoint within {@link SUB_TOLERANCE_REACH} tolerances of
 * one of `other`'s faces, read off their facets (a curved face's chord
 * can only leave such an edge unread, and the Boolean a numerical
 * failure, as before). A closed curve's one vertex is not such an edge.
 * @internal
 */
export function subToleranceEdgeOn(mesh: HalfEdgeMesh, other: HalfEdgeMesh): boolean {
    const tol = contextLinearTolerance(rigidSpan([mesh]), 0);
    const mids: Vector3[] = [];
    for (const h of mesh.halfEdges.values()) {
        const from = h.twin?.vertex;
        if (!from || from === h.vertex) continue;
        if (from.position.distanceTo(h.vertex.position) < tol) mids.push(from.position.clone().add(h.vertex.position).multiplyScalar(0.5));
    }
    if (mids.length === 0) return false;
    const reach = SUB_TOLERANCE_REACH * tol;
    const facets = tessellateMeshForBsp(other, 'B', booleanChord());
    return mids.some((m) => facets.some((f) => {
        const v = f.vertices;
        for (let k = 1; k + 1 < v.length; k++) if (distanceToTriangle(m, v[0], v[k], v[k + 1]) <= reach) return true;
        return false;
    }));
}

/** The distance from `p` to the triangle `a b c` (Ericson, Real-Time Collision Detection, 5.1.5). */
function distanceToTriangle(p: Vector3, a: Vector3, b: Vector3, c: Vector3): number {
    const ab = new Vector3().subVectors(b, a), ac = new Vector3().subVectors(c, a), ap = new Vector3().subVectors(p, a);
    const d1 = ab.dot(ap), d2 = ac.dot(ap);
    if (d1 <= 0 && d2 <= 0) return p.distanceTo(a);
    const bp = new Vector3().subVectors(p, b);
    const d3 = ab.dot(bp), d4 = ac.dot(bp);
    if (d3 >= 0 && d4 <= d3) return p.distanceTo(b);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return p.distanceTo(a.clone().addScaledVector(ab, d1 / (d1 - d3)));
    const cp = new Vector3().subVectors(p, c);
    const d5 = ab.dot(cp), d6 = ac.dot(cp);
    if (d6 >= 0 && d5 <= d6) return p.distanceTo(c);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return p.distanceTo(a.clone().addScaledVector(ac, d2 / (d2 - d6)));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return p.distanceTo(b.clone().addScaledVector(new Vector3().subVectors(c, b), (d4 - d3) / (d4 - d3 + d5 - d6)));
    const denom = 1 / (va + vb + vc);
    return p.distanceTo(a.clone().addScaledVector(ab, vb * denom).addScaledVector(ac, vc * denom));
}

/** Whether box `a` lies in box `b`. */
const boxInside = (a: Box, b: Box): boolean => a.min.every((m, k) => m >= b.min[k] && a.max[k] <= b.max[k]);

/** Whether boxes `a` and `b` overlap or touch. */
const boxesMeet = (a: Box, b: Box): boolean => a.min.every((m, k) => m <= b.max[k]) && b.min.every((m, k) => m <= a.max[k]);

/** How many shells an operand pair may hold for the unions to be tried before the shells are checked. */
const FEW_SHELLS = 8;

const shellCount = (mesh: HalfEdgeMesh) => findSolidShells(mesh).solids.length;

/**
 * `mesh` with each cluster of its closed shells whose boxes overlap
 * united into one, the shells that overlap nothing kept as they are; `null`
 * when no two shells overlap, or a union fails.
 */
function unitedShells(mesh: HalfEdgeMesh, run: BspRun): HalfEdgeMesh | null {
    const { solids, hasSketch } = findSolidShells(mesh);
    if (hasSketch || solids.length < 2) return null;
    const boxes = solids.map((faces) => shellBox(mesh, faces));
    const clusters = overlapClusters(boxes);
    if (clusters.every((c) => c.length === 1)) return null;
    const shells = solidShellsKeepingIds(mesh, solids);
    const parts: HalfEdgeMesh[] = [];
    for (const cluster of clusters) {
        // Largest first: each union then adds a small part to a large one.
        cluster.sort((i, j) => solids[j].size - solids[i].size || i - j);
        let acc = shells[cluster[0]];
        for (const k of cluster.slice(1)) {
            const r = run(acc, shells[k], 'union', false);
            if (!r.ok) return null;
            acc = r.mesh;
        }
        parts.push(acc);
    }
    return parts.length === 1 ? parts[0] : meshUnionOfParts(parts[0], parts.slice(1));
}

type Box = { min: [number, number, number]; max: [number, number, number] };

function shellBox(mesh: HalfEdgeMesh, faces: ReadonlySet<string>): Box {
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const id of faces) {
        const f = mesh.faces.get(id);
        if (!f) continue;
        for (const v of mesh.getFaceVertices(f)) {
            const p = [v.position.x, v.position.y, v.position.z];
            for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
        }
    }
    return { min, max };
}

/**
 * Indices of `boxes` in clusters of boxes that overlap or touch, by the
 * transitive closure. Touching counts: solids pressed face to face leave
 * their contact faces lying on each other, wound opposite ways, and the
 * engine's assembly open (Thingi10K 1017019's blocks), as overlapping
 * ones do.
 */
function overlapClusters(boxes: readonly Box[]): number[][] {
    const parent = boxes.map((_, i) => i);
    const find = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
    for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
            if (boxesMeet(boxes[i], boxes[j])) parent[find(i)] = find(j);
        }
    }
    const byRoot = new Map<number, number[]>();
    boxes.forEach((_, i) => { const r = find(i); byRoot.set(r, [...(byRoot.get(r) ?? []), i]); });
    return [...byRoot.values()];
}

/** The corners of the triangles of `polys`, nine numbers a triangle. */
function trianglesOf(polys: readonly BspPolygon[]): Float64Array {
    const tris = polys.filter((p) => p.vertices.length === 3);
    const out = new Float64Array(9 * tris.length);
    tris.forEach((t, i) => t.vertices.forEach((v, c) => { out[9 * i + 3 * c] = v.x; out[9 * i + 3 * c + 1] = v.y; out[9 * i + 3 * c + 2] = v.z; }));
    return out;
}

/** Whether a closed shell of `mesh` has two faces that pass through, or lie on, each other. */
function shellCrossesItself(mesh: HalfEdgeMesh): boolean {
    // Flat-faced meshes only (a soup read from a file). A curved part's tessellation crosses itself where a
    // tolerant imported edge's two faces are faceted each on its own surface (ABC 00068663, 00070148): that
    // is not a fold of the part, and its failure stays the numerical failure it is. A ruled face of straight
    // rails whose corners lie in one plane is flat (a box the cuboid verb made, fuzz finds).
    for (const f of mesh.faces.values()) if (f.surface.kind !== 'planar' && !isEffectivelyPlanar(mesh, f)) return false;
    const { solids } = findSolidShells(mesh);
    const shellOf = new Map<string, number>();
    solids.forEach((faces, k) => { for (const id of faces) shellOf.set(id, k); });
    if (overlapsItself(mesh, (f, g) => shellOf.get(f) !== undefined && shellOf.get(f) === shellOf.get(g))) return true;
    const byShell = new Map<number, BspPolygon[]>();
    for (const p of tessellateMeshForBsp(mesh, 'A', booleanChord())) {
        const k = p.sourceFace ? shellOf.get(p.sourceFace.faceId) : undefined;
        if (k === undefined) continue;
        let list = byShell.get(k);
        if (!list) byShell.set(k, (list = []));
        list.push(p);
    }
    return [...byShell.values()].some((polys) => surfaceCrossesItself(trianglesOf(polys), toleranceContext.linear));
}
