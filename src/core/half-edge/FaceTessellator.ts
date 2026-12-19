/**
 * FaceTessellator — the face tessellation core (plan 2026-11-24 T1): the per-kind dispatch a face's fill goes through, written once.
 *
 * - {@link surfaceStrip}: a face that is its surface's own grid (a ruled
 *   strip, a tangent developable, a rational Bézier or NURBS patch), when
 *   it has no inner loops and the kind's strip tessellator accepts it. A
 *   flat ruled face whose strip folds (a concave quad) is left to the
 *   flat fill.
 * - {@link flatFill}: earcut over the face's dense boundary, all loops,
 *   wound to the face's normal.
 *
 * The viewport's fill (`ViewportFill.emitViewportFace`) and the
 * surface-following triangulation (`FaceFillTriangles.faceFillTriangles`)
 * both emit from these, each keeping its own reading of an empty strip
 * and its own grid fill for `host-patch` / `trimmed-*` faces (the
 * viewport's from the mesh's composer grid, the other per face). The BSP
 * and MeshGL emitters move here in T2 and T3.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { earcutTouchingHoles } from './EarcutTouchingHoles';
import { fanWayPoints, keepEveryRingPoint, reduceCollinearRuns, splitAtRingPointsOnEdges, type WayPoints } from './CollinearRuns';
import { TOLERANCES } from '../math/KernelTolerances';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { isConic } from './EdgeCurve';
import { conicFrameOf } from '../math/EllipseMath';
import { tessellateFaceBoundaryAllLoops } from './EdgeTessellation';
import { hasRails, isRuledChain, isTangentDevelopable, isRationalBezierBicubicPatchFace, isNurbsSurfaceBicubicFace } from './FaceSurface';
import { edgeDeviation, type ChordDeviation } from './RenderDeviation';
import { loopChordCaps } from './LoopChordClearance';
import type { RuledStripGeometry } from './RuledSurface';
import { editLane } from './EditLane';
import { degenerateLoopAreaFloorSq, PATH_NORMAL_AREA_CALIBRATION } from './FaceDetection';

/**
 * A face drawn on its surface's own grid: `ruled` for a rail pair or an
 * n-sided ruled chain (the strip the curvature ramp and the ruling overlay
 * read), `grid` for the other kinds.
 * @internal
 */
export interface SurfaceStrip {
    kind: 'ruled' | 'grid';
    strip: RuledStripGeometry;
}

/**
 * {@link SurfaceStrip} of `face`, or `null` when it has inner loops (the
 * strips sample the whole parameter domain and never read them: ADR-006
 * H5), is not a strip kind, its tessellator refused, or it is a flat
 * ruled face whose strip folds. A strip may be empty.
 * @internal
 */
export function surfaceStrip(mesh: HalfEdgeMesh, face: Face, deviation: ChordDeviation): SurfaceStrip | null {
    if (face.innerLoops.length > 0) return null;
    const s = face.surface;
    // ADR-031 F5c-kernel: walks the substrate's `(t, s)`; the directrix is on the descriptor, not a boundary edge.
    if (isTangentDevelopable(s)) return grid(editLane().tessellateTangentDevelopableFace(face));
    // ADR-009 F5a Phase 3d-kernel: tensor-product de Casteljau over a `(u, v)` grid.
    if (isRationalBezierBicubicPatchFace(s)) return grid(editLane().tessellateRationalBezierBicubicPatchFace(face));
    // ADR-035 Phase 1: the decomposed rational bicubic patches (cached on the descriptor), each on its grid.
    if (isNurbsSurfaceBicubicFace(s)) return grid(editLane().tessellateNurbsSurfaceBicubicFace(face));
    // ADR-002: a strip between the two rails; ADR-100 amendment: an n-sided `ruled-chain` face is the same strip.
    if (hasRails(s) || isRuledChain(s)) {
        const strip = editLane().tessellateRuledFace(face, deviation);
        // A flat face whose strip folds over (a concave quad: its rulings cross) is filled flat.
        return strip && !flatStripFolds(mesh, face, strip.positions) ? { kind: 'ruled', strip } : null;
    }
    return null;
}

function grid(strip: RuledStripGeometry | null): SurfaceStrip | null {
    return strip ? { kind: 'grid', strip } : null;
}

/**
 * The flat fill of `face`: earcut over its dense boundary (`points`, outer
 * loop first, then each inner loop of three or more points), `indices`
 * three a triangle wound to `normal`, and each point's topological
 * vertex id (`null` for a sample along a curved edge). `null` when the
 * outer loop has fewer than three points.
 * @internal
 */
export interface FlatFill {
    points: Vector3[];
    vertexIds: (string | null)[];
    indices: number[];
    normal: Vector3;
}

/**
 * {@link FlatFill} of `face`.
 * @internal
 */
export function flatFill(mesh: HalfEdgeMesh, face: Face, deviation: ChordDeviation): FlatFill | null {
    // Straight-only faces: one point per topological vertex; curved edges are
    // sampled so the triangulation tracks the analytic boundary (digons and
    // full-circle monogons included). ADR-006 H5: inner loops are cut out.
    // A hole closer to another loop than their chords' sag: those edges finer (`LoopChordClearance`).
    const caps = face.innerLoops.length > 0 ? loopChordCaps(mesh, [face], (he) => edgeDeviation(deviation, he)) : undefined;
    const allLoops = tessellateFaceBoundaryAllLoops(mesh, face, deviation, caps);
    if (allLoops.outer.points.length < 3) return null;
    const validInnerLoops = allLoops.innerLoops.filter((inner) => inner.points.length >= 3);
    let points: Vector3[];
    let vertexIds: (string | null)[];
    const holeStartIndices: number[] = [];
    if (validInnerLoops.length === 0) {
        // Hot path: most faces have no holes; the outer arrays are used as they are.
        points = allLoops.outer.points;
        vertexIds = allLoops.outer.vertexIds;
    } else {
        points = allLoops.outer.points.slice();
        vertexIds = allLoops.outer.vertexIds.slice();
        for (const inner of validInnerLoops) {
            holeStartIndices.push(points.length);
            for (let k = 0; k < inner.points.length; k++) {
                points.push(inner.points[k]);
                vertexIds.push(inner.vertexIds[k]);
            }
        }
    }
    const normal = flatFillNormal(mesh, face, allLoops.outer.points);
    // earcut's 2D input: the normal's dominant axis dropped.
    const flatCoordinates: number[] = [];
    const ax = Math.abs(normal.x), ay = Math.abs(normal.y), az = Math.abs(normal.z);
    for (const p of points) {
        if (ax > ay && ax > az) flatCoordinates.push(p.y, p.z);
        else if (ay > ax && ay > az) flatCoordinates.push(p.x, p.z);
        else flatCoordinates.push(p.x, p.y);
    }
    // Hole starts in VERTEX units; none: earcut runs as without holes.
    const indices = earcutCorners(flatCoordinates, holeStartIndices, points);
    // earcut winds every triangle one way in the 2D frame whichever way the
    // boundary runs, so after the drop of an axis the triangles face +x, −y
    // or +z by the dominant axis alone: a face facing the other way came out
    // wound against its normal and the viewport drew its back.
    windTrianglesTo(indices, points, normal);
    return { points, vertexIds, indices, normal };
}

/**
 * `earcut` over `flatCoordinates` (holes from `holeStartIndices`), each
 * ring's straight runs taken out first and fanned back in afterwards
 * ({@link reduceCollinearRuns}, {@link fanWayPoints}), as the core's
 * planar sampler does. Plain `earcut` takes three points on one line for
 * an ear when rounding turns them the right way: a triangle of no area
 * whose middle point lies on its long edge, a T-junction against the
 * neighbor that draws that edge (NIST FTC 09: a hole of 36 whose loop runs
 * straight through two of its vertices). A face with no run triangulates
 * exactly as before.
 */
function earcutCorners(flatCoordinates: number[], holeStartIndices: readonly number[], points: readonly Vector3[]): number[] {
    const n = points.length;
    const starts = [0, ...holeStartIndices, n];
    const wayPoints: WayPoints = new Map();
    const reduced: number[][] = [];
    const rings: number[][] = [];
    let anyRun = false;
    for (let r = 0; r + 1 < starts.length; r++) {
        const ring: number[] = [];
        for (let i = starts[r]; i < starts[r + 1]; i++) ring.push(i);
        rings.push(ring);
        const { corners } = reduceCollinearRuns(ring, points, wayPoints);
        if (corners.length !== ring.length) anyRun = true;
        reduced.push(corners);
    }
    if (!anyRun) return splitAtRingPointsOnEdges(keepEveryRingPoint(earcutTouchingHoles(flatCoordinates, holeStartIndices), rings, points), rings, points);
    const coords: number[] = [];
    const toIndex: number[] = [];
    const holes: number[] = [];
    for (let r = 0; r < reduced.length; r++) {
        const corners = reduced[r];
        if (corners.length < 3) {
            // A ring that is all one line: no area of its own to cut out,
            // and an outer ring of no area has no fill.
            if (r === 0) return [];
            continue;
        }
        if (r > 0) holes.push(toIndex.length);
        for (const i of corners) {
            coords.push(flatCoordinates[2 * i], flatCoordinates[2 * i + 1]);
            toIndex.push(i);
        }
    }
    const tris = earcutTouchingHoles(coords, holes);
    return splitAtRingPointsOnEdges(keepEveryRingPoint(fanWayPoints(tris.map((k) => toIndex[k]), wayPoints), rings, points), rings, points);
}

/**
 * The normal a flat fill of `face` is wound to and shaded by: the face's
 * plane, on the side its outer loop runs round (`outerPts`, the loop's
 * dense samples, arcs walked the loop's way).
 *
 * The plane comes from Newell on the corner vertices, or for a digon or a
 * monogon (where Newell on 1–2 corners is the zero vector) from the
 * `arc.normal` of a curved boundary edge, all of which lie in the plane.
 * Neither gives the side. An arc's normal is the plane's, not the face's
 * side of it (the bottom of a cylinder and its top share a circle's axis
 * and face opposite ways), and the corner polygon can wind against its
 * own loop where the arcs between the corners outweigh the chords (NIST
 * CTC 05's holed plates: seven corners round a loop of arcs, the corner
 * polygon turned over, the fill drawn from behind). The side is the dense
 * outer loop's Newell, which is also the last-ditch plane.
 * @internal
 */
function flatFillNormal(mesh: HalfEdgeMesh, face: Face, outerPts: readonly Vector3[]): Vector3 {
    const side = new Vector3();
    for (let i = 0; i < outerPts.length; i++) {
        const a = outerPts[i];
        const b = outerPts[(i + 1) % outerPts.length];
        side.x += (a.y - b.y) * (a.z + b.z);
        side.y += (a.z - b.z) * (a.x + b.x);
        side.z += (a.x - b.x) * (a.y + b.y);
    }
    const cornerVerts = mesh.getFaceVertices(face);
    let normal = new Vector3();
    if (cornerVerts.length >= 3) {
        normal = mesh.computePathNormal(cornerVerts);
    } else {
        for (const he of mesh.getFaceHalfEdges(face)) {
            if (isConic(he.curve)) {
                // An arc's normal, or an ADR-107 ellipse's `U × V`.
                const frame = conicFrameOf(he.curve);
                if (frame) normal.copy(frame.normal).normalize();
                break;
            }
        }
    }
    if (normal.lengthSq() < TOLERANCES.zeroVectorLength) {
        // Raw Newell ([L⁴]) against Family 5's deriver on the loop's own
        // extent, so a small lens fills as a unit one does (ADR-083 Wave 1).
        if (side.lengthSq() > degenerateLoopAreaFloorSq(outerPts, PATH_NORMAL_AREA_CALIBRATION)) normal.copy(side).normalize();
        else normal.set(0, 0, 1);
    } else if (normal.dot(side) < 0) {
        normal.negate();
    }
    return normal;
}

/**
 * Whether `positions`, the ruled strip of `face`, folds over a face that is
 * flat. The strip pairs the rails' samples by parameter; on a concave quad
 * the rulings cross, and the strip's triangles turn their backs where they
 * do and cover ground outside the face: the person sees a band of
 * alternating back faces along an edge. A flat face is filled flat
 * instead. (A face that is not flat is the ruled surface itself, folds
 * included, and is drawn as it is.)
 * @internal
 */
function flatStripFolds(mesh: HalfEdgeMesh, face: Face, positions: readonly number[]): boolean {
    let ahead = 0, back = 0;
    let normal: Vector3 | null = null;
    for (let i = 0; i + 8 < positions.length; i += 9) {
        const ux = positions[i + 3] - positions[i], uy = positions[i + 4] - positions[i + 1], uz = positions[i + 5] - positions[i + 2];
        const vx = positions[i + 6] - positions[i], vy = positions[i + 7] - positions[i + 1], vz = positions[i + 8] - positions[i + 2];
        const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
        if (!normal) {
            if (!editLane().isEffectivelyPlanar(mesh, face)) return false;
            normal = mesh.computePathNormal(mesh.getFaceVertices(face));
            if (normal.lengthSq() === 0) return false;
        }
        const d = cx * normal.x + cy * normal.y + cz * normal.z;
        if (d > 0) ahead += d;
        else back -= d;
    }
    // Both ways, each by more than a sliver of the whole.
    return Math.min(ahead, back) > TOLERANCES.flatStripFoldRel * (ahead + back);
}

/**
 * Reorder each triangle of `indices` (three per triangle, into `points`)
 * so it winds counter-clockwise about `normal`. A degenerate triangle is
 * left as it is.
 * @internal
 */
function windTrianglesTo(indices: number[], points: readonly Vector3[], normal: Vector3): void {
    for (let t = 0; t + 2 < indices.length; t += 3) {
        const a = points[indices[t]], b = points[indices[t + 1]], c = points[indices[t + 2]];
        const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
        const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
        const d = (uy * vz - uz * vy) * normal.x + (uz * vx - ux * vz) * normal.y + (ux * vy - uy * vx) * normal.z;
        if (d < 0) {
            const k = indices[t + 1];
            indices[t + 1] = indices[t + 2];
            indices[t + 2] = k;
        }
    }
}

/**
 * Turn a surface fill (the triangles of `positions` from `start`, three
 * numbers a corner, and their `normals` when given) round when it winds
 * against the face's loops; `true` when it did.
 *
 * The loops are the face's orientation. By Stokes, a fill that covers the
 * face and runs the face's way round has the vector area of the face's
 * boundary (`Σ (b − a) × (c − a) = Σ p_i × p_{i+1}` over the loops), so a
 * fill whose vector area points against the boundary's was walked the
 * other way round the surface's parameters. The test asks for a clear
 * answer: the boundary's vector area must be a real fraction of the
 * fill's total area (a closed band, such as a cylinder's wall, has rims
 * that cancel and is left as it is), and the fill must point against it
 * by that fraction too.
 *
 * Turning a fill round reverses each triangle and its normals. Each
 * triangle swaps the two corners its strip layout colors alike (a ruled
 * strip's curvature ramp colors a quad's first triangle `c0, c1, c1` and
 * its second `c0, c1, c0` in the host's face color pass), so the color
 * pass needs no change.
 * @internal
 */
export function orientFillToLoops(
    mesh: HalfEdgeMesh,
    face: Face,
    positions: number[],
    normals: number[] | null,
    start: number,
    deviation: ChordDeviation,
): boolean {
    const pos = positions;
    const fill = new Vector3();
    let total = 0;
    for (let i = start; i + 8 < pos.length; i += 9) {
        const ux = pos[i + 3] - pos[i], uy = pos[i + 4] - pos[i + 1], uz = pos[i + 5] - pos[i + 2];
        const vx = pos[i + 6] - pos[i], vy = pos[i + 7] - pos[i + 1], vz = pos[i + 8] - pos[i + 2];
        const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
        fill.x += cx; fill.y += cy; fill.z += cz;
        total += Math.sqrt(cx * cx + cy * cy + cz * cz);
    }
    if (total === 0) return false;
    const loops = tessellateFaceBoundaryAllLoops(mesh, face, deviation);
    const boundary = new Vector3();
    for (const loop of [loops.outer, ...loops.innerLoops]) {
        const pts = loop.points;
        for (let i = 0; i < pts.length; i++) {
            const a = pts[i];
            const b = pts[(i + 1) % pts.length];
            boundary.x += a.y * b.z - a.z * b.y;
            boundary.y += a.z * b.x - a.x * b.z;
            boundary.z += a.x * b.y - a.y * b.x;
        }
    }
    const span = boundary.length();
    if (span < SURFACE_FILL_ORIENTATION_FRACTION * total) return false;
    if (fill.dot(boundary) / span > -SURFACE_FILL_ORIENTATION_FRACTION * total) return false;
    for (let i = start, t = 0; i + 8 < pos.length; i += 9, t++) {
        // Even triangles swap their 2nd and 3rd corners, odd their 1st and 3rd.
        const p = t % 2 === 0 ? i + 3 : i;
        const q = i + 6;
        for (let k = 0; k < 3; k++) {
            const sp = pos[p + k]; pos[p + k] = pos[q + k]; pos[q + k] = sp;
            if (normals) { const sn = normals[p + k]; normals[p + k] = normals[q + k]; normals[q + k] = sn; }
        }
    }
    if (normals) for (let i = start; i < normals.length; i++) normals[i] = -normals[i];
    return true;
}

/**
 * How clearly a surface fill must disagree with its face's boundary before
 * {@link orientFillToLoops} turns it round, as a fraction of its area.
 */
const SURFACE_FILL_ORIENTATION_FRACTION = 0.25;
