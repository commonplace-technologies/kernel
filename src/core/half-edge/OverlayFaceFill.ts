/**
 * OverlayFaceFill — one face's fill for an overlay (the Offset tool's hover
 * flood), drawn where the viewport draws it.
 *
 * ADR-026 4c-3c put `host-patch` faces — and the rail host each
 * one lies on — on the host's `(u, v)` grid in the main viewport fill, via
 * the lazy `HostPatchImpl.viewportFill`. Overlays that go through
 * `faceFillTriangles` alone still filled such a face flat: a decal or a
 * window pane on a cylinder was flooded as a chord polygon that sagged
 * behind the wall, and the host's flood filled the window in.
 *
 * This is not a third emitter. A face `viewportFill` carries takes those
 * very triangles; every other face takes `faceFillTriangles` unchanged, so
 * it is byte-identical to what the overlay drew before.
 *
 * The whole-mesh fill is the composer's conversion over the patches and
 * their hosts, far too heavy for a per-cursor-move path, so it is memoized
 * on (mesh, mesh version): a hover that moves across faces, or stays on one,
 * costs a map lookup. A mesh with no patch costs one O(F) kind scan per
 * version and nothing after.
 *
 * Lazy fallback (the one ADR-026 4c-3c uses): while the implementation chunk has
 * not landed, `hostPatchImplOrNull()` starts the load and the face takes
 * `faceFillTriangles` — the pre-4c-3c overlay. The first call after the load
 * lands picks up the grid fill for the same version.
 *
 * Imported only by lazily-loaded tools (first-paint budget).
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { faceFillTriangles } from './FaceFillTriangles';
import { hostPatchImplOrNull, meshNeedsGridFill, type HostPatchViewportFill } from './HostPatchCore';

/**
 * A per-consumer memo of a mesh's host-patch fill. Hold one per overlay
 * (the tool owns it), so its lifetime is the tool's.
 * @internal
 */
export class OverlayFaceFill {
    private mesh: HalfEdgeMesh | null = null;
    private version = Number.NaN;
    private hasPatch = false;
    private fill: HostPatchViewportFill | null = null;
    private resolved = false;

    /**
     * `face`'s fill as a flat `[x, y, z, …]` triangle buffer in the mesh's
     * frame, or `null` when it will not triangulate. The returned array may
     * be shared with the memo — callers must not mutate it.
     *
     * @param version - The mesh version the viewport renders against
     *   (`meshVersion`); the memo is rebuilt whenever it or `mesh` changes.
     */
    positions(mesh: HalfEdgeMesh, face: Face, version: number): number[] | null {
        const grid = this.patchFill(mesh, version)?.faces.get(face.id);
        if (grid) return grid.positions;
        return faceFillTriangles(mesh, face);
    }

    /** `true` while `mesh` carries a patch (or a holed curved wall) whose
     * grid fill has not loaded yet. */
    isPending(mesh: HalfEdgeMesh, version: number): boolean {
        this.patchFill(mesh, version);
        return this.hasPatch && !this.resolved;
    }

    private patchFill(mesh: HalfEdgeMesh, version: number): HostPatchViewportFill | null {
        if (mesh !== this.mesh || version !== this.version) {
            this.mesh = mesh;
            this.version = version;
            this.hasPatch = meshNeedsGridFill(mesh);
            this.fill = null;
            this.resolved = false;
        }
        if (!this.hasPatch) return null;
        if (!this.resolved) {
            const impl = hostPatchImplOrNull();
            if (!impl) return null;
            this.fill = impl.viewportFill(mesh);
            this.resolved = true;
        }
        return this.fill;
    }
}
