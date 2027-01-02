/**
 * The cutter an inward push of a curved face carves with: the face's own
 * surface swept along one direction.
 *
 * `OffsetCore.carvePocketIntoSolid` sweeps a face's densified outline as
 * a polygon prism. For a flat face that prism's caps are the face. For a
 * curved one they are not: a cap is filled on the outline alone, as if
 * flat, and a strip of cylinder wall (out along one rim, back along the
 * other) seen along the push is a line, so its fill is any fan across the
 * strip. The carve then took out the wrong volume, and where the fan
 * left a sliver of the host along a rim, the result had a pinched face,
 * depending on how one scale rounded (DeepCAD 0000-00005545).
 *
 * Here the near cap is the face's triangles as the composer emits them
 * (`halfEdgeToMeshGL`), so it lies on the host's own; the far cap is the
 * same triangles moved by the sweep, exactly; and each rim segment sweeps
 * to a wall of two triangles.
 */

import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { flatFaceNormal } from './FaceRegion';
import { halfEdgeToMeshGL, meshGLToHalfEdge, type MeshGLGridReport } from './MeshGLConverter';
import { ANGULAR_RESOLUTION, FLOAT64_EPSILON } from '../math/tolerances/basis';

/**
 * {@link sweepDirection}: the roundings in one Newell term, in float64
 * epsilons (each of the two coordinate sums, their product, and the
 * coordinates' own); the running sum adds one more per term.
 */
const NEWELL_TERM_ROUNDINGS = 4;

/**
 * The unit Newell normal of a closed polygon (zero for a degenerate one),
 * taken about its first point, with every component no larger than the rounding its own sum can carry
 * set to zero.
 *
 * Each term of a component is a product of two coordinate sums, so the
 * sum's error is bounded by a few float64 epsilons per term times the sum
 * of the terms' magnitudes (`|a.y| + |b.y|` by `|a.z| + |b.z|` for `x`).
 * The outline of a cylinder strip has an exactly zero axial component,
 * which comes out of the sum as rounding, 1e-16 of the normal or so. A
 * cutter swept along that would move its far rims off the planes the
 * strip's rims lie in. A real tilt that small is far under any angle the
 * kernel resolves.
 * @internal
 */
export function sweepDirection(points: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    const size = new Vector3();
    if (points.length === 0) return n;
    // About the first point: far from the origin its coordinates' own size
    // would swamp the sums, and the test below would zero a real component
    // (a curved wall at a survey site pushed square to the wrong axis).
    const o = points[0];
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        const ax = a.x - o.x, ay = a.y - o.y, az = a.z - o.z;
        const bx = b.x - o.x, by = b.y - o.y, bz = b.z - o.z;
        n.x += (ay - by) * (az + bz);
        n.y += (az - bz) * (ax + bx);
        n.z += (ax - bx) * (ay + by);
        size.x += (Math.abs(ay) + Math.abs(by)) * (Math.abs(az) + Math.abs(bz));
        size.y += (Math.abs(az) + Math.abs(bz)) * (Math.abs(ax) + Math.abs(bx));
        size.z += (Math.abs(ax) + Math.abs(bx)) * (Math.abs(ay) + Math.abs(by));
    }
    const rounding = (points.length + NEWELL_TERM_ROUNDINGS) * FLOAT64_EPSILON;
    if (Math.abs(n.x) <= rounding * size.x) n.x = 0;
    if (Math.abs(n.y) <= rounding * size.y) n.y = 0;
    if (Math.abs(n.z) <= rounding * size.z) n.z = 0;
    return n.lengthSq() > 0 ? n.normalize() : n;
}

/**
 * Does the sheet `tris` over `positions` face both ways along `direction`?
 *
 * Near cap, far cap and one wall per rim segment close a solid only where
 * the sheet is a graph over the plane square to the sweep: every triangle
 * facing one way along it (or edge-on). A wall whose arc runs past a
 * half turn (DeepCAD 0095-00959441's three-quarter rounds) faces both
 * ways; its sweep passes through itself, the cutter crosses itself, and
 * the carve came out with a face's hole wound like its outline
 * (`cannot-build`). A triangle counts as facing a way when its
 * normal leans that way by more than the angular resolution.
 * @internal
 */
export function foldsAlong(positions: ArrayLike<number>, tris: ArrayLike<number>, direction: Vector3): boolean {
    let forward = false;
    let back = false;
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    for (let t = 0; t < tris.length; t += 3) {
        a.fromArray(positions, 3 * tris[t]);
        b.fromArray(positions, 3 * tris[t + 1]).sub(a);
        c.fromArray(positions, 3 * tris[t + 2]).sub(a);
        const normal = b.cross(c);
        const lean = normal.dot(direction);
        const resolution = ANGULAR_RESOLUTION * normal.length();
        if (lean > resolution) forward = true;
        else if (lean < -resolution) back = true;
        if (forward && back) return true;
    }
    return false;
}

/**
 * The closed cutter swept by `face` of `host` along `direction` (unit)
 * through `distance` (signed: negative into the solid), or `null` where
 * the polygon prism is the right cutter or this one cannot be built: a
 * flat face (a flat quad tagged `ruled` included); a `host-patch` (a window on a curved wall, re-fitted by its
 * own drill); a cutter that starts off the face (`lift`) or slants
 * (`shear`); a face whose triangles are not one sheet with a rim. Throws
 * for a curved face that folds over along the sweep ({@link foldsAlong}):
 * no cutter for it is built yet, and the outline prism is not the face.
 * @internal
 */
export function sweptFaceCutter(
    host: HalfEdgeMesh,
    face: Face,
    direction: Vector3,
    distance: number,
    lift: number,
    shear: Vector3,
): HalfEdgeMesh | null {
    const kind = face.surface.kind;
    if (kind === 'planar' || kind === 'host-patch' || lift !== 0 || shear.lengthSq() > 0) return null;
    // A flat quad is tagged `ruled` too.
    if (flatFaceNormal(host, face)) return null;
    if (!(direction.lengthSq() > 0) || !(Math.abs(distance) > 0)) return null;
    const report: MeshGLGridReport = { gridFaceIds: new Set() };
    const soup = halfEdgeToMeshGL(host, 1, new Set([face.id]), undefined, report);
    const near = report.positions && report.positions.length === soup.vertProperties.length
        ? report.positions
        : Array.from(soup.vertProperties);
    const n = near.length / 3;
    const tris = soup.triVerts;
    if (n < 3 || tris.length < 3) return null;
    if (foldsAlong(near, tris, direction)) throw new Error('the face folds over along the push');

    // The sheet's rim: the directed edges no other triangle runs back along.
    const uses = new Map<string, number>();
    const key = (a: number, b: number) => `${a}|${b}`;
    for (let t = 0; t < tris.length; t += 3) {
        for (let k = 0; k < 3; k++) {
            const a = tris[t + k], b = tris[t + (k + 1) % 3];
            uses.set(key(a, b), (uses.get(key(a, b)) ?? 0) + 1);
        }
    }
    const rim: [number, number][] = [];
    for (const [k, count] of uses) {
        const [a, b] = k.split('|').map(Number);
        if (count !== 1 || (uses.get(key(b, a)) ?? 0) > 1) return null;
        if (!uses.has(key(b, a))) rim.push([a, b]);
    }
    if (rim.length < 3) return null;

    const sweep = direction.clone().multiplyScalar(distance);
    const positions = new Float64Array(6 * n);
    for (let i = 0; i < 3 * n; i += 3) {
        positions[i] = near[i];
        positions[i + 1] = near[i + 1];
        positions[i + 2] = near[i + 2];
        positions[3 * n + i] = near[i] + sweep.x;
        positions[3 * n + i + 1] = near[i + 1] + sweep.y;
        positions[3 * n + i + 2] = near[i + 2] + sweep.z;
    }
    // Near cap as the face winds it, far cap reversed, and each rim edge
    // `a → b` a wall `b → a → a' → b'`: every edge then runs once each way.
    const out: number[] = [];
    for (let t = 0; t < tris.length; t += 3) {
        out.push(tris[t], tris[t + 1], tris[t + 2]);
        out.push(n + tris[t], n + tris[t + 2], n + tris[t + 1]);
    }
    for (const [a, b] of rim) out.push(b, a, n + a, b, n + a, n + b);

    // Outward: which way round depends on the face's winding and the sweep's sign.
    let volume = 0;
    for (let t = 0; t < out.length; t += 3) {
        const [i, j, k] = [3 * out[t], 3 * out[t + 1], 3 * out[t + 2]];
        volume += positions[i] * (positions[j + 1] * positions[k + 2] - positions[j + 2] * positions[k + 1])
            - positions[i + 1] * (positions[j] * positions[k + 2] - positions[j + 2] * positions[k])
            + positions[i + 2] * (positions[j] * positions[k + 1] - positions[j + 1] * positions[k]);
    }
    if (!(volume !== 0)) return null;
    if (volume < 0) for (let t = 0; t < out.length; t += 3) [out[t + 1], out[t + 2]] = [out[t + 2], out[t + 1]];

    const triVerts = Uint32Array.from(out);
    return meshGLToHalfEdge({
        numProp: 3,
        vertProperties: positions,
        triVerts,
        runIndex: Uint32Array.from([0, triVerts.length]),
        runOriginalID: Uint32Array.from([1]),
    });
}
