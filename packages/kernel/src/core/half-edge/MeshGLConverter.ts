/**
 * ADR-007 Phase 2b — the converter between `HalfEdgeMesh` and
 * `manifold-3d`'s triangle-soup `MeshGL` format.
 *
 * `halfEdgeToMeshGL` produces an indexed triangle soup suitable for
 * `new Manifold(new Mesh({...}))`: every face off the tessellation core
 * (plan 2026-11-24, slice T3: `MeshGLEmit.ts`), positions welded, winding
 * CCW from outside.
 *
 * `meshGLToHalfEdge` goes the other way (`MeshGLRebuild.ts`, re-exported
 * here).
 *
 * The viewport's host-patch fill draws from `halfEdgeToMeshGL` too
 * (in the host's viewport fill).
 */

import { type Matrix4 } from '../math/linear';
import { earcut } from '../math/earcut';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Face } from './HalfEdgeMesh';
import { cancelFins } from './SoupRepair';
import { kernelPart } from '../kernelPart';
import { emitCoreSoup } from './MeshGLEmit';
export { cancelFins };
import type { MeshGLSoup } from './MeshGLRebuild';
export { meshGLToHalfEdge, OpenBoundaryRejection, splitAnnularFaces } from './MeshGLRebuild';
export type { MeshGLSoup, MeshGLSoupInput, RunTags } from './MeshGLRebuild';
/** The T-junction heal (`TJunctionHeal.ts`), installed when the manifold bridge loads. */
let soupRepair: ((tris: number[], faceIds: number[] | null, positions: ArrayLike<number>) => void) | null = null;
/** @internal */
export function installSoupRepair(fn: typeof soupRepair): void { soupRepair = fn; }
/**
 * Load the T-junction heal into {@link halfEdgeToMeshGL}: the composer
 * loads it with the manifold bridge, and `loadKernel` loads it for a host
 * that converts without the composer.
 * @internal
 */
export const loadSoupRepair = kernelPart(
    'soup-repair',
    () => import('./TJunctionHeal').then((h) => installSoupRepair(h.healTJunctions)),
    () => soupRepair !== null,
);
import { OWN_SIZE_DEVIATION, type ChordDeviation } from './RenderDeviation';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * ADR-026 4c-3c — what {@link halfEdgeToMeshGL} reports back to a caller
 * that re-uses its grid emission outside the Manifold pipeline (the
 * on-screen renderer's host-patch fill).
 * @internal
 */
export interface MeshGLGridReport {
    /** Faces whose triangles came off a curved grid (a ruled bilinear
     * grid, trimmed or not, or a host-patch on its host's grid) rather
     * than the planar fan / earcut paths. Filled by the caller-supplied set. */
    gridFaceIds: Set<string>;
    /** The position table in float64 (the soup's copy is float32). */
    positions?: number[];
    /** Half-edge id → vertex indices in walk order (the shared rim samples). */
    edgeSampleIndices?: Map<string, number[]>;
    /** Holed grid faces whose holes could not be trimmed, so the grid came
     * out FILLED (the converter's last resort). Filled when supplied; the
     * viewport keeps its own path for these. */
    holeFilledFaceIds?: Set<string>;
}

/**
 * `positions` (float64, flat xyz) taken through `toLocal`, THEN rounded to float32.
 * @internal
 */
export function localFloat32(positions: readonly number[], toLocal: Matrix4): Float32Array {
    const e = toLocal.elements;
    const out = new Float32Array(positions.length);
    for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i], y = positions[i + 1], z = positions[i + 2];
        out[i] = e[0] * x + e[4] * y + e[8] * z + e[12];
        out[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        out[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    }
    return out;
}

/**
 * Walk the mesh and emit an indexed triangle soup. Every vertex appears
 * once; each face is fan-triangulated from its first outer-loop vertex.
 *
 * The output is always "manifold" in the topological sense (every edge
 * shared by exactly two triangles) when the input mesh is itself
 * manifold — we just re-index the existing vertex/triangle relationships
 * without introducing duplicates.
 *
 * @param mesh - The source half-edge mesh. Must have closed face loops.
 * @param originalID - Tag written into `runOriginalID` so manifold
 *   Booleans can later attribute output triangles back to this mesh.
 * @param faceFilter - If provided, only faces whose `id` is in this
 *   set are emitted into the soup. Vertices not referenced by any
 *   filtered face are also dropped. Used by the assembly composer to
 *   extract a single connected shell from a multi-shell mesh —
 *   passing the multi-shell input as one `Manifold` would fail when
 *   shells overlap (manifold-3d rejects self-intersection); per-shell
 *   construction lets `Manifold.union` insert the intersection edges
 *   correctly.
 * @param faceIdsByPrimaryFace - If provided, every output triangle gets
 *   tagged with `faceIdsByPrimaryFace.get(primaryFace.id)` in the
 *   soup's `faceID` array (per-triangle, manifold's `MeshGL.faceID`).
 *   The composer uses this to track which input primary face each
 *   composed face came from after the manifold round-trip — needed for
 *   selection-ID translation in the renderer when drawing void-bearing
 *   assemblies. Pass `undefined` to skip; `faceID` is then omitted from
 *   the soup and Manifold synthesizes IDs from coplanar geometry.
 * @param report - ADR-026 4c-3c. If provided, filled with which faces
 *   came off a curved grid and with the conversion's float64 position
 *   table and per-half-edge sample indices. Does not change the soup.
 * @returns A triangle-soup `MeshGLSoup`.
 * @internal
 */
export function halfEdgeToMeshGL(
    mesh: HalfEdgeMesh,
    originalID: number,
    faceFilter?: ReadonlySet<string>,
    faceIdsByPrimaryFace?: ReadonlyMap<string, number>,
    report?: MeshGLGridReport,
    deviation: ChordDeviation = OWN_SIZE_DEVIATION,
): MeshGLSoup {
    // Plan 2026-11-24 T3: every face off the tessellation core.
    const core = emitCoreSoup(mesh, deviation, faceFilter);
    const tris = core.tris;
    const triFaceIds = faceIdsByPrimaryFace ? core.triFaces.map((id) => faceIdsByPrimaryFace.get(id) ?? 0) : null;
    // Two faces that meet along a CURVED rim are triangulated
    // independently from the same rim samples, each in its own parameter
    // space, and both may cut the same chord across a bend of the rim: the
    // sliver between chord and rim then comes out twice, back to back, a
    // zero-volume fin on an edge four triangles share. Two FLAT faces do it
    // too, along a run of merged edges that bends (ADR-028 R4). Dropping
    // both leaves each face's neighbor meeting the other's across the
    // chord. Two faces that still sample a shared curved edge differently
    // leave a T-junction, which manifold rejects: healed once the bridge
    // has loaded.
    cancelFins(tris, triFaceIds, core.positions.length / 3);
    soupRepair?.(tris, triFaceIds, core.positions);
    const soup: MeshGLSoup = {
        numProp: 3,
        vertProperties: new Float32Array(core.positions),
        triVerts: new Uint32Array(tris),
        runIndex: new Uint32Array([0, tris.length]),
        runOriginalID: new Uint32Array([originalID]),
    };
    if (triFaceIds) soup.faceID = new Uint32Array(triFaceIds);
    if (report) {
        for (const id of core.curvedFaceIds) report.gridFaceIds.add(id);
        for (const id of core.holeFilledFaceIds) report.holeFilledFaceIds?.add(id);
        report.positions = core.positions;
        report.edgeSampleIndices = core.edgeSampleIndices;
    }
    return soup;
}


/** `S(u, v) = (1 − v)·A(u) + v·B(u)` at arbitrary `(u, v)`, linearly
 * interpolated between the grid's rail samples. Exact at grid abscissae
 * (it reduces to the sample itself) and, because the surface is linear
 * in `v`, exact in `v` everywhere. */

/**
 * Triangulate a single planar boundary ring (given as global
 * position-table indices) via earcut, orienting the output so each
 * triangle's normal matches the ring's own Newell normal.
 *
 * The ring is the densified arc boundary of a monogon / digon cap. Its
 * traversal order follows the face's outer-loop winding, so the Newell
 * normal of the ring IS the face's outward normal (the half-edge
 * CCW-from-outside convention the renderer and the bilinear grid both
 * honor). Orienting earcut's output to that normal makes the cap's rim
 * edges run opposite the adjacent wall's rim edges — so the shared rim
 * cancels and the combined soup is a closed 2-manifold.
 *
 * `face` / `mesh` are accepted for parity with the other tessellation
 * helpers and to allow a future arc-plane-normal refinement; the v1
 * orientation is derived purely from the ring geometry, which is robust
 * for the convex circular caps in scope.
 *
 * @internal
 */
export function earcutPlanarRing(
    ring: number[],
    positions: number[],
    _face: Face,
    _mesh: HalfEdgeMesh,
): number[] {
    if (ring.length < 3) return [];

    // Newell normal of the ring (in traversal order).
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const ax = positions[3 * a], ay = positions[3 * a + 1], az = positions[3 * a + 2];
        const bx = positions[3 * b], by = positions[3 * b + 1], bz = positions[3 * b + 2];
        nx += (ay - by) * (az + bz);
        ny += (az - bz) * (ax + bx);
        nz += (ax - bx) * (ay + by);
    }
    const anx = Math.abs(nx), any = Math.abs(ny), anz = Math.abs(nz);

    // Dominant-axis projection: drop the coordinate with the largest
    // |normal component|. Matches the inner-loop earcut path above and
    // the host's renderer's face triangulation.
    const flat: number[] = [];
    for (const idx of ring) {
        const x = positions[3 * idx], y = positions[3 * idx + 1], z = positions[3 * idx + 2];
        // Ties go to the earlier axis: a wall whose normal is (1, 1, 0)
        // projects onto (y, z). Strict comparisons sent it to (x, y), where
        // it is a segment and earcut returns nothing; an exact tie needs a
        // ring symmetric to the bit (both sides sampled alike).
        if (anx >= any && anx >= anz) flat.push(y, z);
        else if (any >= anz) flat.push(x, z);
        else flat.push(x, y);
    }

    const out = earcut(flat, undefined, 2);
    const tris: number[] = [];
    for (let i = 0; i < out.length; i += 3) {
        const g0 = ring[out[i]];
        const g1 = ring[out[i + 1]];
        const g2 = ring[out[i + 2]];
        if (g0 === g1 || g1 === g2 || g0 === g2) continue;
        tris.push(g0, g1, g2);
    }
    orientTrisToNormal(tris, positions, nx, ny, nz);
    return tris;
}

/**
 * Orient an earcut triangulation (in place) to a face's outward normal
 * `(nx, ny, nz)` — the Newell normal of its outer loop.
 *
 * earcut normalizes its outer ring's orientation internally, so every
 * triangle it emits has ONE fixed winding in the projected 2D plane,
 * whatever the input ring's orientation. Whether that matches the 3D
 * outward normal depends on which axis was dropped and its sign (the
 * `(x, z)` projection is orientation-reversing), so the triangles are
 * either all right or all reversed, and one decision covers the face.
 *
 * The decision is an AREA-WEIGHTED VOTE: the sum over all triangles of
 * `cross · normal`, where `cross` is the triangle's un-normalized normal
 * (twice its area). It used to be read off the first triangle whose
 * cross product cleared an absolute `1e-18`. A densified
 * boundary (a planar face beside a non-degenerate ruled quad, whose
 * shared edge expands to N collinear samples) lets earcut emit a sliver
 * first; on a face that is planar only within the merge's sag gate that
 * sliver stands nearly edge-on to the face, so the sign of its dot
 * product is rounding noise, and the whole face was flipped on it. In the
 * sum a sliver weighs what its area weighs, which is nothing.
 */
function orientTrisToNormal(
    tris: number[],
    positions: number[],
    nx: number,
    ny: number,
    nz: number,
): void {
    let agreement = 0;
    for (let t = 0; t + 2 < tris.length; t += 3) {
        const a = 3 * tris[t], b = 3 * tris[t + 1], c = 3 * tris[t + 2];
        const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
        const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
        agreement += (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz;
    }
    if (agreement < 0) {
        for (let t = 0; t + 2 < tris.length; t += 3) {
            const tmp = tris[t + 1];
            tris[t + 1] = tris[t + 2];
            tris[t + 2] = tmp;
        }
    }
}

/** Drop consecutive repeated indices and a repeated closing index, so
 * earcut sees a clean simple ring. */

/**
 * Orientation guard (found in a live test 2026-07-25): every solid fed to Manifold must be positively
 * oriented, or the Boolean semantics silently invert — a difference
 * against an inside-out negative returns the UNCUT host plus the
 * host∩cutter intersection as a second shell ("void doesn't cut").
 *
 * The deployed convention is that def meshes are always positively
 * wound (`sign` is metadata; the void tool authors `-1` defs normally
 * wound). This guard normalizes at the soup level anyway, healing
 * defs damaged by the pre-fix sign conversion's winding reversal — saved
 * projects compose correctly without resaving — and hardening the
 * composer against any future orientation drift.
 *
 * Signed volume via the divergence theorem over the triangle soup;
 * negative ⇒ flip every triangle's winding in place.
 */
/** @internal */
export function orientSoupPositive(soup: {
    numProp: number;
    vertProperties: ArrayLike<number> & { [i: number]: number };
    triVerts: { length: number; [i: number]: number };
}): void {
    const vp = soup.vertProperties;
    const tv = soup.triVerts;
    const np = soup.numProp;
    let vol6 = 0;
    for (let t = 0; t < tv.length; t += 3) {
        const a = tv[t] * np;
        const b = tv[t + 1] * np;
        const c = tv[t + 2] * np;
        const ax = vp[a], ay = vp[a + 1], az = vp[a + 2];
        const bx = vp[b], by = vp[b + 1], bz = vp[b + 2];
        const cx = vp[c], cy = vp[c + 1], cz = vp[c + 2];
        vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    }
    if (vol6 < 0) {
        for (let t = 0; t < tv.length; t += 3) {
            const tmp = tv[t + 1];
            tv[t + 1] = tv[t + 2];
            tv[t + 2] = tmp;
        }
    }
}
