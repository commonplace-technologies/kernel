import { OrthographicCamera, PerspectiveCamera, Vector3, type Camera } from 'three';
export const AXIS_DASH_PX = 6;
export const AXIS_DASH_GAP_PX = 4;
const _p = new Vector3();
export function worldUnitsPerPixelAt(camera: Camera, viewportHeightPx: number, point: {
    x: number;
    y: number;
    z: number;
}): number | null {
    if (viewportHeightPx <= 0)
        return null;
    if (camera instanceof OrthographicCamera) {
        const zoom = camera.zoom || 1;
        return Math.abs(camera.top - camera.bottom) / zoom / viewportHeightPx;
    }
    if (camera instanceof PerspectiveCamera) {
        const depth = -_p.set(point.x, point.y, point.z).applyMatrix4(camera.matrixWorldInverse).z;
        if (!(depth > 0))
            return null;
        const fov = (camera.fov * Math.PI) / 180;
        return (2 * depth * Math.tan(fov / 2)) / (camera.zoom || 1) / viewportHeightPx;
    }
    return null;
}
