/**
 * Which side the viewport draws each face on, read off the drawn
 * triangles alone.
 *
 * The viewport draws a triangle's front where it winds counter-clockwise
 * (`FrontSide`), and the back of any face in the back-face color. So on
 * a closed solid every drawn triangle must wind to face out of it, or the
 * person sees a reversed face. Whether a triangle faces out is read with
 * no reference to the kernel: from just off its front, a ray crosses the
 * solid's drawn surface an even number of times when the front is
 * outside (the parity of the drawn soup, which does not depend on how
 * anything is wound).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { emitViewportFace, resolveHostPatchViewportFill, softEdgeSmoothNormals, type ViewportFaceFillSinks } from './ViewportFill';
import { OWN_SIZE_DEVIATION } from './RenderDeviation';
import { isMeshClosed } from './MeshValidator';
import { meshStoresRadialRing, radialEdgeOpsOrNull } from './RadialRingCore';

/** One face's drawn triangles, as sampled.
 * @internal */
export interface FaceSides {
    id: string;
    kind: string;
    /** Triangles sampled (slivers are skipped). */
    sampled: number;
    /** Sampled triangles whose front faces into the solid and back out of it. */
    inward: number;
    /** Sampled triangles wound clearly against their normals (shaded as if lit from behind). */
    againstNormals: number;
}

/**
 * The faces of `mesh`'s closed shells: every face of a closed mesh, and of
 * a mesh with attached sheets (ADR-110 D7) the shells' alone. A sheet has
 * no inside, so either of its sides may face the person.
 */
function shellFaces(mesh: HalfEdgeMesh): Set<string> {
    if (meshStoresRadialRing(mesh)) {
        const ops = radialEdgeOpsOrNull();
        if (ops) return new Set([...ops.closedShellFaces(mesh)].map((f) => f.id));
    }
    return new Set(isMeshClosed(mesh) ? mesh.faces.keys() : []);
}

/** The drawn sides of every face of `mesh`'s closed shells. At most `perFace` triangles a face are sampled.
 * @internal */
export function renderedFaceSides(mesh: HalfEdgeMesh, perFace = 16): FaceSides[] {
    const shells = shellFaces(mesh);
    const faces = drawnFaces(mesh).filter((ft) => shells.has(ft.id));
    const soup: number[] = [];
    for (const ft of faces) for (const x of ft.positions) soup.push(x);
    let extent = 1;
    for (const x of soup) extent = Math.max(extent, Math.abs(x));
    const lift = 1e-5 * extent;
    // Off-axis, so a ray seldom runs along an edge of the soup.
    const skew = new Vector3(0.0123, -0.0217, 0.0311);
    const out: FaceSides[] = [];
    let first = 0;
    const a = new Vector3(), b = new Vector3(), c = new Vector3(), w = new Vector3(), n = new Vector3();
    for (const ft of faces) {
        const count = ft.positions.length / 9;
        const step = Math.max(1, Math.floor(count / perFace));
        const p = ft.positions, q = ft.normals;
        let sampled = 0, inward = 0, againstNormals = 0;
        for (let t = 0; t < count; t += step) {
            const i = 9 * t;
            a.set(p[i], p[i + 1], p[i + 2]);
            b.set(p[i + 3], p[i + 4], p[i + 5]);
            c.set(p[i + 6], p[i + 7], p[i + 8]);
            w.subVectors(b, a).cross(c.clone().sub(a));
            // A sliver (earcut's bridge to a hole) faces nowhere in float32.
            if (w.length() < SLIVER * extent ** 2) continue;
            w.normalize();
            sampled++;
            n.set(q[i] + q[i + 3] + q[i + 6], q[i + 1] + q[i + 4] + q[i + 7], q[i + 2] + q[i + 5] + q[i + 8]);
            // Clearly against: an edge-on sliver of a bent loop's fill is not.
            if (n.lengthSq() > 0 && n.normalize().dot(w) < -AGAINST) againstNormals++;
            const center = a.add(b).add(c).multiplyScalar(1 / 3);
            const dir = w.clone().add(skew).normalize();
            const frontInside = crossings(soup, center.clone().addScaledVector(w, lift), dir, first + t) % 2 === 1;
            // A face with the solid on both sides (a face inside it) has no
            // outside to face: only a front inside with the back outside is
            // a face drawn reversed.
            const backInside = crossings(soup, center.clone().addScaledVector(w, -lift), dir.negate(), first + t) % 2 === 1;
            if (frontInside && !backInside) inward++;
        }
        out.push({ id: ft.id, kind: mesh.faces.get(ft.id)?.surface.kind ?? '?', sampled, inward, againstNormals });
        first += count;
    }
    return out;
}

/** Twice a triangle's area, as a fraction of the model's extent squared, below which it is a sliver. */
const SLIVER = 1e-5;

/**
 * Each face's triangles as the viewport fills them (`emitViewportFace`, with
 * the frame's own options), emitted afresh: the frame cache keys a face's
 * record on the kernel journal, which a test's direct edits may bypass.
 */
function drawnFaces(mesh: HalfEdgeMesh): Array<{ id: string; positions: number[]; normals: number[] }> {
    const { fill } = resolveHostPatchViewportFill(mesh);
    const opts = {
        isCurvatureOn: false, isFaceDebugOn: false, hostPatchFill: fill,
        smoothNormalByFaceVertex: softEdgeSmoothNormals(mesh),
        deviation: OWN_SIZE_DEVIATION,
    };
    const out: Array<{ id: string; positions: number[]; normals: number[] }> = [];
    for (const face of mesh.faces.values()) {
        const sinks: ViewportFaceFillSinks = { facePositions: [], faceNormals: [], colorContexts: [], rulingPositions: [], idToIndex: new Map() };
        emitViewportFace(mesh, face, opts, sinks);
        // What the GPU is handed.
        if (sinks.colorContexts.length > 0) out.push({ id: face.id, positions: Array.from(new Float32Array(sinks.facePositions)), normals: Array.from(new Float32Array(sinks.faceNormals)) });
    }
    return out;
}

/**
 * The faces drawn reversed (most of the face faces into its solid) or with
 * a triangle wound against its own normals (a fold: the sawtooth band of
 * back faces). A stray triangle that reads inward with its normals agreeing
 * is left out: a ray from a sliver between near-coincident faces of a
 * tangled model can count a crossing too many.
 * @internal
 */
export function misdrawnFaces(mesh: HalfEdgeMesh): FaceSides[] {
    return renderedFaceSides(mesh).filter((f) => 2 * f.inward > f.sampled || f.againstNormals > 0);
}

/** The cosine past which a triangle's winding is against its normals. */
const AGAINST = 0.25;

/** How many triangles of `soup` (nine numbers each) the ray `origin + s·dir`, `s > 0`, crosses; triangle `skip` aside. */
function crossings(soup: readonly number[], origin: Vector3, dir: Vector3, skip: number): number {
    let hits = 0;
    for (let t = 0, i = 0; i < soup.length; t++, i += 9) {
        if (t === skip) continue;
        const ax = soup[i], ay = soup[i + 1], az = soup[i + 2];
        const e1x = soup[i + 3] - ax, e1y = soup[i + 4] - ay, e1z = soup[i + 5] - az;
        const e2x = soup[i + 6] - ax, e2y = soup[i + 7] - ay, e2z = soup[i + 8] - az;
        // Möller–Trumbore.
        const px = dir.y * e2z - dir.z * e2y, py = dir.z * e2x - dir.x * e2z, pz = dir.x * e2y - dir.y * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (det === 0) continue;
        const tx = origin.x - ax, ty = origin.y - ay, tz = origin.z - az;
        const u = (tx * px + ty * py + tz * pz) / det;
        if (u < 0 || u > 1) continue;
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
        const v = (dir.x * qx + dir.y * qy + dir.z * qz) / det;
        if (v < 0 || u + v > 1) continue;
        if ((e2x * qx + e2y * qy + e2z * qz) / det > 0) hits++;
    }
    return hits;
}
