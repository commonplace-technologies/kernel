import { Vector3, type Camera, type OrthographicCamera, type PerspectiveCamera, } from 'three';
import { ladderUnits, type DisplayUnits as UnitSystem } from './displayUnits';
import { groundGridWeights as ladderWeights, groundLadder as ladderOf } from './groundLadder';
const groundGridWeights = (pxPerWorld: number, units: UnitSystem) => ladderWeights(pxPerWorld, ladderUnits(units));
const groundLadder = (units: UnitSystem) => ladderOf(ladderUnits(units));
import { scaleBarLetter, scaleBarReadingFor, type ScaleBarTick } from './scaleBarPick';
const PARAM_RESOLUTION = 1e-9;
const SCALE_BAR_WHOLE_REL = 1e-6;
export const GROUND_SCALE_BAR_OFFSET_PX = 40;
export const GROUND_SCALE_BAR_MAJORS = 2;
export const GROUND_SCALE_BAR_MIN_RUNG_ALPHA = 0.01;
export const GROUND_SCALE_BAR_GRAZING_COS = 0.02;
export type GroundAxis = 'x' | 'y';
export interface GroundScaleBarLayout {
    units: UnitSystem;
    anchor: {
        x: number;
        y: number;
    };
    axis: GroundAxis;
    sign: 1 | -1;
    worldLength: number;
    segments: number;
    ticks: ScaleBarTick[];
    unitTag: string;
    pxPerWorld: number;
    pxPerWorldAcross: number;
    gridPxPerWorld: number;
    rung: number;
    endsOnGrid: boolean;
    sample: {
        x: number;
        y: number;
    };
    key: string;
}
const _origin = new Vector3();
const _dir = new Vector3();
const _fwd = new Vector3();
const _p = new Vector3();
function isOrtho(camera: Camera): camera is OrthographicCamera {
    return (camera as OrthographicCamera).isOrthographicCamera === true;
}
function isPersp(camera: Camera): camera is PerspectiveCamera {
    return (camera as PerspectiveCamera).isPerspectiveCamera === true;
}
function originWorldPerPx(camera: Camera, height: number): number | null {
    camera.getWorldDirection(_fwd);
    if (isOrtho(camera)) {
        _dir.copy(_fwd);
        _origin.set(0, 0, 0).applyMatrix4(camera.matrixWorldInverse);
        const depth = -_origin.z;
        if (depth < camera.near || depth > camera.far)
            return null;
    }
    else if (isPersp(camera)) {
        _origin.setFromMatrixPosition(camera.matrixWorld);
        _dir.copy(_origin).negate();
        const dist = _dir.length();
        if (!(dist > 0))
            return null;
        _dir.divideScalar(dist);
        const depth = dist * _dir.dot(_fwd);
        if (depth <= camera.near || depth > camera.far)
            return null;
    }
    else {
        return null;
    }
    if (!(_dir.z < -GROUND_SCALE_BAR_GRAZING_COS))
        return null;
    let worldPerPx: number;
    if (isOrtho(camera)) {
        const zoom = camera.zoom || 1;
        worldPerPx = Math.abs(camera.top - camera.bottom) / zoom / Math.max(1, height);
    }
    else {
        const persp = camera as PerspectiveCamera;
        const depth = -_p.set(0, 0, 0).applyMatrix4(persp.matrixWorldInverse).z;
        const halfFov = (persp.fov * Math.PI) / 360;
        worldPerPx = (2 * depth * Math.tan(halfFov)) / (persp.zoom || 1) / Math.max(1, height);
    }
    return worldPerPx > 0 && Number.isFinite(worldPerPx) ? worldPerPx : null;
}
function toScreen(camera: Camera, x: number, y: number, width: number, height: number): {
    x: number;
    y: number;
} | null {
    _p.set(x, y, 0).project(camera);
    if (!Number.isFinite(_p.x) || !Number.isFinite(_p.y) || _p.z < -1 || _p.z > 1)
        return null;
    return { x: ((_p.x + 1) / 2) * width, y: ((1 - _p.y) / 2) * height };
}
function screenPerWorld(camera: Camera, x: number, y: number, axis: GroundAxis, eps: number, width: number, height: number): {
    x: number;
    y: number;
} | null {
    const dx = axis === 'x' ? eps : 0;
    const dy = axis === 'y' ? eps : 0;
    const a = toScreen(camera, x - dx, y - dy, width, height);
    const b = toScreen(camera, x + dx, y + dy, width, height);
    if (!a || !b)
        return null;
    return { x: (b.x - a.x) / (2 * eps), y: (b.y - a.y) / (2 * eps) };
}
export interface GroundScaleBarRung {
    rung: number;
    endsOnGrid: boolean;
}
function divides(length: number, rung: number): boolean {
    const q = length / rung;
    return q >= 1 - PARAM_RESOLUTION && Math.abs(q - Math.round(q)) <= SCALE_BAR_WHOLE_REL * q;
}
export function groundScaleBarRung(worldLength: number, gridPxPerWorld: number, units: UnitSystem): GroundScaleBarRung | null {
    if (!(worldLength > 0) || !(gridPxPerWorld > 0))
        return null;
    const drawn = groundGridWeights(gridPxPerWorld, units).filter((w) => w.alpha >= GROUND_SCALE_BAR_MIN_RUNG_ALPHA);
    if (drawn.length === 0)
        return null;
    let best: {
        rung: number;
        alpha: number;
    } | null = null;
    for (const w of drawn) {
        if (!divides(worldLength, w.rung))
            continue;
        if (!best || w.alpha > best.alpha || (w.alpha === best.alpha && w.rung > best.rung)) {
            best = { rung: w.rung, alpha: w.alpha };
        }
    }
    if (best)
        return { rung: best.rung, endsOnGrid: true };
    let ideal = worldLength;
    for (const r of groundLadder(units))
        if (divides(worldLength, r))
            ideal = r;
    let fallback = drawn[0].rung;
    for (const w of drawn) {
        if (Math.abs(Math.log(w.rung / ideal)) < Math.abs(Math.log(fallback / ideal)))
            fallback = w.rung;
    }
    return { rung: fallback, endsOnGrid: false };
}
export function groundScaleBarSeesGround(camera: Camera, width: number, height: number): boolean {
    return width > 0 && height > 0 && originWorldPerPx(camera, height) !== null
        && toScreen(camera, 0, 0, width, height) !== null;
}
export function groundScaleBarLayout(camera: Camera, width: number, height: number, units: UnitSystem): GroundScaleBarLayout | null {
    const origin = originScale(camera, width, height);
    if (!origin)
        return null;
    const { lenX, lenY, at } = origin;
    const pxPerWorld = lenX;
    const gridPxPerWorld = lenX;
    const reading = scaleBarReadingFor(pxPerWorld, units);
    if (!reading)
        return null;
    const snap = groundScaleBarRung(reading.worldLength, gridPxPerWorld, units);
    if (!snap)
        return null;
    const { rung, endsOnGrid } = snap;
    const { x: ax, y: ay } = anchorFor(lenX, lenY);
    const ticks: ScaleBarTick[] = [
        { fraction: 0, label: reading.ticks[0].label },
        { fraction: 0.5, label: scaleBarLetter(reading.worldLength / 2, reading, units) },
        { fraction: 1, label: reading.ticks[reading.ticks.length - 1].label },
    ];
    const labels = ticks.map((t) => t.label).join('|');
    const key = `${units}|${reading.worldLength}|${labels}|${reading.unitTag}|${ax}|${ay}`;
    return {
        units,
        anchor: { x: ax, y: ay },
        axis: 'x',
        sign: 1,
        worldLength: reading.worldLength,
        segments: GROUND_SCALE_BAR_MAJORS,
        ticks,
        unitTag: reading.unitTag,
        pxPerWorld,
        pxPerWorldAcross: lenY,
        gridPxPerWorld,
        rung,
        endsOnGrid,
        sample: at,
        key,
    };
}
function originScale(camera: Camera, width: number, height: number): {
    lenX: number;
    lenY: number;
    at: {
        x: number;
        y: number;
    };
} | null {
    if (!(width > 0) || !(height > 0))
        return null;
    const eps = originWorldPerPx(camera, height);
    if (eps === null)
        return null;
    const at = toScreen(camera, 0, 0, width, height);
    if (!at)
        return null;
    const vX = screenPerWorld(camera, 0, 0, 'x', eps, width, height);
    const vY = screenPerWorld(camera, 0, 0, 'y', eps, width, height);
    if (!vX || !vY)
        return null;
    const lenX = Math.hypot(vX.x, vX.y);
    const lenY = Math.hypot(vY.x, vY.y);
    const det = vX.x * vY.y - vY.x * vX.y;
    if (!(Math.abs(det) > PARAM_RESOLUTION * lenX * lenY))
        return null;
    return { lenX, lenY, at };
}
function anchorFor(lenX: number, lenY: number): {
    x: number;
    y: number;
} {
    return {
        x: Number((GROUND_SCALE_BAR_OFFSET_PX / lenX).toPrecision(6)),
        y: -Number((GROUND_SCALE_BAR_OFFSET_PX / lenY).toPrecision(6)),
    };
}
export function groundScaleBarPoint(layout: GroundScaleBarLayout, fraction: number): {
    x: number;
    y: number;
} {
    const d = layout.sign * layout.worldLength * fraction;
    return layout.axis === 'x'
        ? { x: layout.anchor.x + d, y: layout.anchor.y }
        : { x: layout.anchor.x, y: layout.anchor.y + d };
}
