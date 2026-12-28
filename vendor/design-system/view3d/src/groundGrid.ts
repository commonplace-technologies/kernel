import type { ShaderMaterial, Vector2 } from 'three';
import { basis, parallelHalfExtents, type OrbitCamera } from './orbitCamera';
import { GROUND_GRID_MIN_SPACING_PX } from './groundLadder';
export * from './groundGridMaterial';
import { setGroundGridFade } from './groundGridMaterial';
export function updateGroundGridView(material: ShaderMaterial, cam: OrbitCamera, aspect: number, far: number, pixelRatio: number): void {
    const u = material.uniforms;
    let cx = cam.eye[0];
    let cy = cam.eye[1];
    let extent: number;
    if (cam.projection === 'parallel') {
        const { forward } = basis(cam);
        if (forward[2] < -1e-9) {
            const s = Math.min(-cam.eye[2] / forward[2], far);
            cx += forward[0] * s;
            cy += forward[1] * s;
        }
        const { halfWidth, halfHeight } = parallelHalfExtents(cam, aspect);
        extent = 2 * far + Math.hypot(2 * halfWidth, 2 * halfHeight);
    }
    else {
        extent = Number.isFinite(far) ? far : 1e4;
    }
    (u.uCenter.value as Vector2).set(cx, cy);
    u.uExtent.value = extent;
    setGroundGridFade(material, cam.projection === 'parallel' ? 0 : cam.eye[2]);
    u.uMinPx.value = GROUND_GRID_MIN_SPACING_PX * (pixelRatio > 0 ? pixelRatio : 1);
    const rungs = u.uRungs.value as number[];
    const phases = u.uPhase.value as Vector2[];
    const count = u.uRungCount.value as number;
    for (let i = 0; i < count; i++) {
        const px = cx / rungs[i];
        const py = cy / rungs[i];
        phases[i].set(px - Math.floor(px), py - Math.floor(py));
    }
}
