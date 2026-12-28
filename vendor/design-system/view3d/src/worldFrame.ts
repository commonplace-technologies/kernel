import { Group, Matrix4, OrthographicCamera, PerspectiveCamera, Quaternion, Vector3, type Camera, type Color, } from 'three';
import { AxesFigure, GroundScaleBarFigure } from './modelerFrame';
import { GROUND_SCALE_BAR_LAYER, GROUND_SCALE_BAR_SETTLE_MS } from './groundScaleBar';
import type { DisplayUnits } from './displayUnits';
import type { Viewport } from './orbitCamera';
export const SCALE_BAR_SETTLE_MS = GROUND_SCALE_BAR_SETTLE_MS;
export function displayUnitsFor(metersPerUnit: number, units: 'metric' | 'imperial'): DisplayUnits {
    if (units === 'imperial')
        return 'feet';
    return metersPerUnit < 0.01 ? 'millimeters' : 'meters';
}
const _m = new Matrix4();
const _p = new Vector3();
const _q = new Quaternion();
const _s = new Vector3();
export function cameraInSpace(camera: Camera, space: Matrix4, out: {
    parallel: OrthographicCamera;
    perspective: PerspectiveCamera;
}): Camera {
    _m.copy(space).invert().multiply(camera.matrixWorld);
    _m.decompose(_p, _q, _s);
    const k = _s.x;
    let c: OrthographicCamera | PerspectiveCamera;
    if (camera instanceof OrthographicCamera) {
        c = out.parallel;
        Object.assign(c, {
            left: camera.left * k, right: camera.right * k, top: camera.top * k, bottom: camera.bottom * k,
            near: camera.near * k, far: camera.far * k, zoom: camera.zoom,
        });
    }
    else {
        const p = camera as PerspectiveCamera;
        c = out.perspective;
        Object.assign(c, { fov: p.fov, aspect: p.aspect, near: p.near * k, far: p.far * k, zoom: p.zoom });
    }
    c.layers.mask = camera.layers.mask;
    c.position.copy(_p);
    c.quaternion.copy(_q);
    c.scale.set(1, 1, 1);
    c.updateMatrixWorld(true);
    c.updateProjectionMatrix();
    return c;
}
export class WorldFrame {
    readonly group = new Group();
    private readonly meters = new Group();
    private readonly axes: AxesFigure;
    private readonly bar: GroundScaleBarFigure;
    private readonly spaceCamera = { parallel: new OrthographicCamera(), perspective: new PerspectiveCamera() };
    private axesShown = true;
    private barShown = true;
    constructor(metersPerUnit = 1, units: 'metric' | 'imperial' = 'metric', onFont?: () => void) {
        this.axes = new AxesFigure(['#000', '#000', '#000'], '#000', onFont);
        this.bar = new GroundScaleBarFigure(displayUnitsFor(metersPerUnit, units), onFont);
        this.meters.scale.setScalar(1 / metersPerUnit);
        this.meters.add(this.axes.group, this.bar.group);
        this.group.add(this.meters);
    }
    setReach(_radius: number): void { }
    recolor(axes: readonly Color[], ink: Color, paper: Color): void {
        this.axes.recolor(axes, ink);
        this.bar.recolor(ink, paper);
    }
    setOpacity(opacity: number): void {
        this.axes.setOpacity(Math.max(0, Math.min(1, opacity)));
    }
    setParts(parts: {
        axes?: boolean;
        scaleBar?: boolean;
    }): void {
        if (parts.axes !== undefined)
            this.axesShown = parts.axes;
        if (parts.scaleBar !== undefined) {
            this.barShown = parts.scaleBar;
            this.bar.reset();
        }
        this.axes.group.visible = this.axesShown;
        if (!this.barShown)
            this.bar.group.visible = false;
    }
    setResolution(_width: number, _height: number): void { }
    get showsAxes(): boolean {
        return this.axesShown;
    }
    update(camera: Camera, viewport: Viewport, nowMs = 0): number | null {
        this.meters.updateWorldMatrix(true, false);
        const cam = cameraInSpace(camera, this.meters.matrixWorld, this.spaceCamera);
        if (this.axesShown)
            this.axes.update(cam, viewport.height);
        if (!this.barShown)
            return null;
        camera.layers.enable(GROUND_SCALE_BAR_LAYER);
        return this.bar.update(cam, viewport.width, viewport.height, nowMs) ? 16 : null;
    }
    dispose(): void {
        this.axes.dispose();
        this.bar.dispose();
    }
}
