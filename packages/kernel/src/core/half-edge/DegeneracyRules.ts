/**
 * `validateMesh` rules 33, 34 and 40 and the signed-volume
 * fan walk, split out of
 * `MeshValidator.ts` to keep that file under its size entry.
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { FaceLoopCorruption, chordHasNoBearing, walkLoopStrict } from './DegeneracyErrors';
import { VertexRingCorruption } from './VertexRing';
import { WorkStopped } from '../WorkLimits';
import { newellNormal } from './ShortCurvedLoop';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { FLOAT64_EPSILON, RESOLUTION_REL } from '../math/tolerances/basis';
import { hypot3 } from '../math/hypot';

/** A point, read only. */
type Point = { readonly x: number; readonly y: number; readonly z: number };
const ORIGIN: Point = { x: 0, y: 0, z: 0 };

/**
 * Rule 34's band: a loop's `|Newell|` below this fraction of its extent²
 * has no area to rounding (corners collinear in floating point give a few
 * ulps of extent², `FLOAT64_EPSILON`; the drag-start extrude's wall,
 * 1e-12 high at unit extent, is about 140× above it). Rule 24 (planar
 * flatness) stands down below it: a loop with no area has no plane.
 * @internal
 */
export const ZERO_AREA_REL = 64 * FLOAT64_EPSILON;

/**
 * The error `validateMesh` reports when a walker meets a broken loop or
 * ring partway through its rules, so the mesh is never reported
 * clean because a later rule could not run. Anything else is rethrown,
 * unless `any` (the public `validate`, which reports what it finds and
 * never throws on the model's data): then any error but a stop the
 * caller asked for (`WorkStopped`) is reported the same way.
 * @internal
 */
export function validationStopped(e: unknown, any = false): string {
    const walker = e instanceof FaceLoopCorruption || e instanceof VertexRingCorruption;
    if (!walker && (!any || !(e instanceof Error) || e instanceof WorkStopped)) throw e;
    return `Mesh: validation stopped: ${(e as Error).message}`;
}

/**
 * Rule 33. Rational edge weights. A `rational-bezier-cubic`
 * or `rational-bezier-general` edge needs every weight finite and positive
 * (`EdgeCurve.ts`); the loader copies them verbatim, and a zero or
 * sign-mixed one makes the evaluators' weight sum vanish, where they throw
 * `SingularRationalEvaluation`. The face-surface rules cover surfaces; this
 * is the edge's own curve. Twins share one curve object, so each is
 * checked once.
 * @internal
 */
export function checkRationalEdgeWeights(mesh: HalfEdgeMesh): string[] {
    const errors: string[] = [];
    const seen = new Set<unknown>();
    for (const [id, h] of mesh.halfEdges) {
        const c = h.curve;
        if (c.type !== 'rational-bezier-cubic' && c.type !== 'rational-bezier-general') continue;
        if (seen.has(c)) continue;
        seen.add(c);
        const bad = c.weights.findIndex((w) => !(Number.isFinite(w) && w > 0));
        if (bad >= 0) {
            errors.push(`HalfEdge ${id}: ${c.type} weight ${bad} is ${c.weights[bad]} (every weight must be finite and > 0)`);
        }
    }
    return errors;
}

/**
 * Rule 40. A straight edge of no length: a `line` edge
 * between two distinct vertices at one position, to the coordinates' own
 * resolution (`chordHasNoBearing`). It has no direction, so the fan sorts
 * place it on the `+U` axis of the vertex's tangent plane wherever the
 * rest of the fan is. `makeEdgeVertex` refuses to make one; this reports
 * one made any other way (a vertex moved onto its neighbor, a file).
 * Each edge is reported once.
 * @internal
 */
export function checkZeroLengthLines(mesh: HalfEdgeMesh): string[] {
    const errors: string[] = [];
    const seen = new Set<HalfEdge>();
    for (const [id, h] of mesh.halfEdges) {
        const t = h.twin;
        if (h.curve.type !== 'line' || !t || seen.has(t)) continue;
        seen.add(h);
        if (t.vertex === h.vertex || !chordHasNoBearing(t.vertex.position, h.vertex.position)) continue;
        errors.push(`HalfEdge ${id}: straight edge from vertex ${t.vertex.id} to vertex ${h.vertex.id} has no length (rule 40)`);
    }
    return errors;
}

/**
 * Rule 34. Zero-area face. A `planar` or `ruled` face whose
 * straight-edged outer loop has no Newell area to rounding (its corners
 * collinear, or the loop running out and back over itself) covers
 * nothing. No other rule reads area, so a box whose top was folded onto
 * one edge passed as valid. A twisted straight-edged quad still has area
 * (its diagonals are not parallel); a face made thin on purpose (the
 * drag-start extrude of 1e-12) still has area and passes. Curved outlines
 * are left to rule 8d and the surface rules. A loop of one or two
 * straight edges has no area at all (two lines between the same corners
 * lie on each other): a file can hold one, though no verb draws it. Such
 * loops are read when `shortLoops` (the public `validate`, which judges a
 * model as given); the gates inside verbs and readers leave them, as they
 * always have, so what a reader builds does not change.
 *
 * On by default since 2026-11-25 (`validateMesh`'s `checkZeroArea`;
 * the retired limitation `zero-area-faces-are-reported-only-on-request`
 * lists what made such faces until then). A loop whose area cancels
 * because it crosses itself is not one ({@link crossesItself}); an
 * assembly of one face per triangle that a merge then absorbs (the
 * Boolean's reference assembly) passes `checkZeroArea: false`.
 * @internal
 */
export function checkZeroAreaFaces(mesh: HalfEdgeMesh, shortLoops = false): string[] {
    const errors: string[] = [];
    for (const [faceId, face] of mesh.faces) {
        const outer = straightOuterLoop(mesh, face, shortLoops);
        if (!outer) continue;
        if (straightLoopHasNoArea(outer.map((e) => e.vertex.position))) {
            errors.push(`Face ${faceId}: zero-area face (its straight outer loop encloses no area)`);
        }
    }
    return errors;
}

/**
 * Rule 34's reading of one loop of straight sides, by its corners in walk
 * order: no Newell area to rounding, and not a loop whose area cancels
 * because it crosses itself. A builder asks it before it makes a face
 * (`loftBetweenEdges`: two straight rails on one line).
 * @internal
 */
export function straightLoopHasNoArea(corners: Parameters<typeof newellNormal>[0]): boolean {
    const extent = scaleFor(corners);
    return newellNormal(corners).length() <= ZERO_AREA_REL * extent * extent && !crossesItself(corners, extent);
}

/**
 * Whether two sides of a closed polygon that do not share a corner cross
 * at a point inside both, the sides not parallel. A loop whose area
 * cancels because it crosses itself (a figure eight of two equal halves
 * wound opposite ways) covers area: it is a self-crossing, which
 * `SelfCrossing.ts` finds and reports (ADR-108 Layer 4), not a face with
 * none. A loop collapsed onto a line, or one running out and back over
 * itself, has no such pair: its sides overlap, they do not cross.
 * O(n²) in the corners; read only for a loop rule 34 has already found
 * to have no area.
 */
function crossesItself(corners: readonly Point[], extent: number): boolean {
    const n = corners.length;
    const tol = RESOLUTION_REL * extent; // where the two sides meet, to the kernel's resolution
    for (let i = 0; i < n; i++) {
        const a = corners[i], b = corners[(i + 1) % n];
        const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
        for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue; // the side before corner 0 shares it
            const c = corners[j], d = corners[(j + 1) % n];
            const vx = d.x - c.x, vy = d.y - c.y, vz = d.z - c.z;
            // Closest points of the two lines: a + s·u and c + t·v.
            const wx = a.x - c.x, wy = a.y - c.y, wz = a.z - c.z;
            const uu = ux * ux + uy * uy + uz * uz, vv = vx * vx + vy * vy + vz * vz, uv = ux * vx + uy * vy + uz * vz;
            const uw = ux * wx + uy * wy + uz * wz, vw = vx * wx + vy * wy + vz * wz;
            const den = uu * vv - uv * uv; // |u × v|²
            if (!(den > ZERO_AREA_REL * uu * vv)) continue; // parallel: overlap, not a crossing
            const s = (uv * vw - vv * uw) / den, t = (uu * vw - uv * uw) / den;
            if (!(s > 0 && s < 1 && t > 0 && t < 1)) continue;
            const gx = wx + s * ux - t * vx, gy = wy + s * uy - t * vy, gz = wz + s * uz - t * vz;
            if (hypot3(gx, gy, gz) <= tol) return true;
        }
    }
    return false;
}

/** The outer loop of a `planar` or `ruled` face of straight edges, else null; of three or more unless `shortLoops`. */
function straightOuterLoop(mesh: HalfEdgeMesh, face: Face, shortLoops: boolean): HalfEdge[] | null {
    const kind = face.surface.kind;
    if ((kind !== 'planar' && kind !== 'ruled') || !face.outerLoop) return null;
    let outer: HalfEdge[];
    try {
        outer = mesh.getFaceHalfEdges(face, 'outer');
    } catch (e) {
        if (e instanceof FaceLoopCorruption) return null; // rule 2 reports the loop
        throw e;
    }
    if (outer.length < (shortLoops ? 1 : 3) || outer.some((e) => e.curve && e.curve.type !== 'line')) return null;
    return outer;
}

/**
 * Triangle-fan accumulator for one boundary loop. Returns 6× the
 * loop's contribution to the divergence-theorem volume sum so the
 * caller can defer the divide. `computeSignedVolume`'s, in
 * `MeshValidator.ts`.
 *
 * Taken about `o`, which a closed shell's sum does not depend on. About
 * the world origin, a shell far from it sums triple products of size
 * `|p|³` that cancel to its volume, and the rounding left is of size
 * `ε|p|³`: a 1 cm box at 1e5 from the origin measured negative, and the
 * validator refused it as inside out. The
 * caller passes a point at the shell's own scale.
 * @internal
 */
export function loopSignedVolume6(start: HalfEdge, o: Point = ORIGIN): number {
    // A partial fan's sum is not the loop's volume: a loop that does not
    // close throws.
    const loop = walkLoopStrict(start, 'computeSignedVolume');
    const p0 = start.vertex.position;
    const ax = p0.x - o.x, ay = p0.y - o.y, az = p0.z - o.z;
    let v6 = 0;
    for (let i = 1; i + 1 < loop.length; i++) {
        const p1 = loop[i].vertex.position;
        const p2 = loop[i + 1].vertex.position;
        const bx = p1.x - o.x, by = p1.y - o.y, bz = p1.z - o.z;
        const cx = p2.x - o.x, cy = p2.y - o.y, cz = p2.z - o.z;
        // (a · (b × c)) — scalar triple product about `o`.
        v6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    }
    return v6;
}

/**
 * Whether triangle `t` of a soup encloses no area, to rounding (rule 34's
 * band): `meshGLToHalfEdge` lets such a triangle merge across groups.
 * @internal
 */
export function zeroAreaTriangle(pos: ArrayLike<number>, numProp: number, tv: ArrayLike<number>, t: number): boolean {
    const a = tv[3 * t] * numProp, b = tv[3 * t + 1] * numProp, c = tv[3 * t + 2] * numProp;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const cr = hypot3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    const ext = Math.max(hypot3(ux, uy, uz), hypot3(vx, vy, vz), hypot3(vx - ux, vy - uy, vz - uz));
    return cr <= ZERO_AREA_REL * ext * ext;
}
