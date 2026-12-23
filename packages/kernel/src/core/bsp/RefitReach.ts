/**
 * Which operands the BSP engine's curved re-fit can answer for in good
 * time: past a face that is neither flat nor a rail wall
 * (`OffsetPlan.isRefittableRailWall`), only the exact engine runs. The
 * re-fit takes patch walls too, but on an imported part the BSP engine
 * can take half an hour (NIST CTC 01 AP242-e1: 1,857 s for a push's
 * carve; ABC 00069097: a box subtract past 30 minutes on a threaded part
 * (#1071)), and its answer there is kept only where nothing is
 * left faceted.
 * @internal
 */
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { isRefittableRailWall } from '../half-edge/OffsetPlan';
import { flatFaceNormal } from '../half-edge/FaceRegion';

/**
 * `true` when `mesh` has a face that is neither planar, nor flat, nor a
 * wall the rail re-fit takes (`isRefittableRailWall`).
 * @internal
 */
export function beyondRefit(mesh: HalfEdgeMesh): boolean {
    for (const f of mesh.faces.values()) {
        if (f.surface.kind !== 'planar' && !isRefittableRailWall(f) && !flatFaceNormal(mesh, f)) return true;
    }
    return false;
}
