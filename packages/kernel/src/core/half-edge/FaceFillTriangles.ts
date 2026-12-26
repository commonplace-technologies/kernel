/**
 * FaceFillTriangles — one face's triangles as a flat `[x, y, z, …]`
 * world-space position buffer (3 floats per vertex, 3 vertices per
 * triangle), for every reader of a face's fill: the selection and hover
 * highlights, area and flux, the kernel query.
 *
 * They are the tessellation core's (`CoreFaceTriangles`), the triangles
 * the viewport draws the face with, so a highlight hugs a curved face as
 * it is drawn. Until the core's lazy chunk (the curve evaluator) loads, a
 * flat face has its flat fill and a curved face none.
 *
 * Pure geometry, no Three.js scene objects: callers wrap the returned
 * positions in whatever `BufferGeometry` / overlay they need.
 */
import type { HalfEdgeMesh, Face } from './HalfEdgeMesh';
import { hostPatchImplOrNull, loadHostPatchImpl } from './HostPatchCore';
import { cornersEffectivelyPlanar } from '../math/NonDegenerateTriple';
import { OWN_SIZE_DEVIATION, type ChordDeviation } from './RenderDeviation';
import { holdingFaceModels } from '../math/FaceModelHold';
import { Vector3 } from '../math/linear';
import { flatFill, orientFillToLoops } from './FaceTessellator';

/** A face the flat fill draws on its surface: a planar face, or one whose every edge is straight and whose corners lie in a plane. */
function flatWithoutCore(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.surface.kind === 'planar') return true;
    for (const he of mesh.getFaceHalfEdges(face, 'all')) if (he.curve.type !== 'line') return false;
    return cornersEffectivelyPlanar(mesh.getFaceVertices(face).map((v) => v.position));
}

/** `positions`, a surface's fill, wound round the face's loops as the viewport's is (a copy when it is turned). */
function facingOut(mesh: HalfEdgeMesh, face: Face, positions: number[], deviation: ChordDeviation): number[] {
    const out = positions.slice();
    return orientFillToLoops(mesh, face, out, null, 0, deviation) ? out : positions;
}

/**
 * Triangulate one face into a flat world-space position buffer.
 *
 * Returns `null` when the face cannot be tessellated (degenerate boundary,
 * missing surface, fewer than 3 outer-loop points) — callers should skip it.
 *
 * @param mesh - The half-edge mesh owning `face`.
 * @param face - The face to triangulate.
 * @param deviation - Chord-deviation tolerance for curved-surface
 *   tessellation: the viewport's rule for the frame
 *   (`RenderDeviation.displayDeviationRule`) so the output matches the
 *   on-screen face fill exactly; by default each curve's own.
 * @internal
 */
export function faceFillTriangles(
    mesh: HalfEdgeMesh,
    face: Face,
    deviation: ChordDeviation = OWN_SIZE_DEVIATION,
): number[] | null {
    // The tessellation core's triangles, once its lazy chunk has loaded:
    // the ones the viewport draws the face with.
    const core = holdingFaceModels(() => hostPatchImplOrNull()?.faceTriangles(mesh, face, deviation));
    // A holed strip whose holes would not trim keeps the viewport's path.
    if (core !== undefined && !core?.filled) {
        if (!core) return null;
        return core.wound ? core.positions : facingOut(mesh, face, core.positions, deviation);
    }
    // Until it loads, only a flat face has a fill (the flat one): a curved
    // face's would chord its surface, so it has none, and the load starts.
    if (core === undefined && !flatWithoutCore(mesh, face)) {
        void loadHostPatchImpl().catch(() => undefined);
        return null;
    }
    // The flat fill: earcut over the dense boundary (all loops), as the
    // viewport's; also a holed strip's whose holes would not trim.
    const flat = flatFill(mesh, face, deviation);
    if (!flat || flat.indices.length === 0) return null;
    const out: number[] = [];
    for (let i = 0; i < flat.indices.length; i++) {
        const p = flat.points[flat.indices[i]];
        out.push(p.x, p.y, p.z);
    }
    return out;
}

/**
 * The vector area of a fill's triangles, and their flux of the position
 * field about `origin`.
 * @internal
 */
export function fillMeasure(tris: readonly number[], origin: Vector3): { vec: Vector3; flux: number } {
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    const vec = new Vector3();
    let flux = 0;
    for (let i = 0; i + 8 < tris.length; i += 9) {
        a.fromArray(tris, i).sub(origin);
        b.fromArray(tris, i + 3).sub(origin).sub(a);
        c.fromArray(tris, i + 6).sub(origin).sub(a);
        const n = b.cross(c);
        vec.addScaledVector(n, 0.5);
        flux += a.dot(n) / 2;
    }
    return { vec, flux };
}
