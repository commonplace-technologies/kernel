/**
 * FaceFillTriangles — surface-following triangulation of a single face into
 * a flat `[x, y, z, …]` world-space position buffer (3 floats per vertex,
 * 3 vertices per triangle).
 *
 * Extracted from the host's renderer's selected-face highlight memo so the
 * SAME tessellation (ruled strip → tangent-developable → Bézier → NURBS →
 * planar earcut, in priority order, with the empty-positions and
 * inner-loop fixes) feeds BOTH the selection highlight AND the offset tool
 * hover-face highlight. Keeping one source of truth means a hover highlight
 * hugs a curved face exactly the way the selection highlight does — no flat
 * fan floating through a cylinder's bulge.
 *
 * Pure geometry, no Three.js scene objects: callers wrap the returned
 * positions in whatever `BufferGeometry` / overlay they need.
 */
import type { HalfEdgeMesh, Face } from './HalfEdgeMesh';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { gridPatchImplOrNull } from './TrimmedPatchCore';
import { hostPatchImplOrNull, needsGridPatchFill } from './HostPatchCore';
import { OWN_SIZE_DEVIATION, type ChordDeviation } from './RenderDeviation';
import { flatFill, orientFillToLoops, surfaceStrip } from './FaceTessellator';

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
    const core = hostPatchImplOrNull()?.faceTriangles(mesh, face, deviation);
    // A holed strip whose holes would not trim keeps the viewport's path.
    if (core !== undefined && !core?.filled) {
        if (!core) return null;
        return core.wound ? core.positions : facingOut(mesh, face, core.positions, deviation);
    }
    // Until then, the viewport's earlier path. The strips and the flat fill are the viewport's own (`FaceTessellator`),
    // so a highlight lands on the viewport's triangles; a face with inner
    // loops takes no strip (a holed wall's opening stays open), and a strip
    // that comes back empty gives the flat fill its chance.
    // ADR-026 §G — a `trimmed-rail` face is filled on its own surface's
    // grid (holes included); the planar fallback below would chord it.
    if (face.surface.kind === 'trimmed-rail') {
        const fill = trimmedRailImplOrNull()?.fill(mesh, face, deviation);
        if (fill && fill.length > 0) return facingOut(mesh, face, fill, deviation);
    }
    // ADR-108 K4 — a `trimmed-patch` face, or a grid kind with holes, on
    // its surface's own cells.
    if (needsGridPatchFill(face)) {
        const fill = gridPatchImplOrNull()?.fill(mesh, face, deviation);
        if (fill && fill.length > 0) return facingOut(mesh, face, fill, deviation);
    }
    const surface = surfaceStrip(mesh, face, deviation);
    if (surface && surface.strip.positions.length > 0) return facingOut(mesh, face, surface.strip.positions, deviation);

    // ── Planar fallback — earcut over the dense boundary (all loops), as the viewport's flat fill ──
    const flat = flatFill(mesh, face, deviation);
    if (!flat || flat.indices.length === 0) return null;
    const out: number[] = [];
    for (let i = 0; i < flat.indices.length; i++) {
        const p = flat.points[flat.indices[i]];
        out.push(p.x, p.y, p.z);
    }
    return out;
}
