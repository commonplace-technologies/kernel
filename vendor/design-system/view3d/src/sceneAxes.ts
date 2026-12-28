import { Matrix4, Quaternion, Vector3, type Camera, type LineDashedMaterial, type LineSegments, } from 'three';
import { AXIS_DASH_GAP_PX, AXIS_DASH_PX, worldUnitsPerPixelAt } from './axisDash';
export const AXIS_LENGTH = 1000;
export const AXIS_NEGATIVE_NAME = 'scene-axis-negative';
export const AXIS_LETTER_NAME = 'scene-axis-letter';
export const AXIS_GLYPH_SIZE_PX = 32;
export const GLYPH_SIZE = AXIS_GLYPH_SIZE_PX;
export const AXIS_GLYPH_ALONG_PX = 56;
export const GLYPH_ALONG = AXIS_GLYPH_ALONG_PX;
export const GAP_PAD = 10;
export const TEXTURE_PX = 128;
export const FONT_TEXELS = 112;
export const AXIS_DOT_RADIUS_PX = 3.5;
export const DOT_RADIUS_PX = AXIS_DOT_RADIUS_PX;
export const DOT_ARGS: [
    number,
    number
] = [DOT_RADIUS_PX, 24];
export const DASH_PX = AXIS_DASH_PX;
export const DASH_GAP_PX = AXIS_DASH_GAP_PX;
export const STUB_PX = 3 * DASH_PX + 2 * DASH_GAP_PX;
export const PLANE_ARGS: [
    number,
    number
] = [GLYPH_SIZE, GLYPH_SIZE];
export const AXIS_UNIT_POSITIONS: readonly Float32Array[] = [
    new Float32Array([0, 0, 0, 1, 0, 0]),
    new Float32Array([0, 0, 0, 0, 1, 0]),
    new Float32Array([0, 0, 0, 0, 0, 1]),
];
export const AXIS_NEGATIVE_POSITIONS: readonly Float32Array[] = [
    new Float32Array([0, 0, 0, -AXIS_LENGTH, 0, 0]),
    new Float32Array([0, 0, 0, 0, -AXIS_LENGTH, 0]),
    new Float32Array([0, 0, 0, 0, 0, -AXIS_LENGTH]),
];
export const AXIS_NEGATIVE_DISTANCES = new Float32Array([0, AXIS_LENGTH]);
export const AXIS_DIRS: readonly Vector3[] = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)];
export type LetterMount = 'along' | 'up';
export const LETTERS = [
    { char: 'X', position: [GLYPH_ALONG, 0, 0], mount: 'along', inkAxis: 'width', normal: [0, 0, 1] },
    { char: 'Y', position: [0, GLYPH_ALONG, 0], mount: 'up', inkAxis: 'height', normal: [0, 0, 1] },
    { char: 'Z', position: [0, 0, GLYPH_ALONG], mount: 'up', inkAxis: 'height', normal: [0, -1, 0] },
] as const;
export const _toCam = new Vector3();
export const _right = new Vector3();
export const _up = new Vector3();
export const _basis = new Matrix4();
export const _screenUp = new Vector3();
export function turnLetterAboutAxis(axis: Vector3, mount: LetterMount, toCamera: Vector3, normal: Vector3, out: Matrix4, screenUp?: Vector3): Matrix4 {
    const along = toCamera.dot(axis);
    const nx = toCamera.x - along * axis.x;
    const ny = toCamera.y - along * axis.y;
    const nz = toCamera.z - along * axis.z;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-9 * Math.max(1, toCamera.length()))
        normal.set(nx / len, ny / len, nz / len);
    if (mount === 'along') {
        _right.copy(axis);
        _up.crossVectors(normal, axis);
    }
    else {
        _up.copy(axis);
        _right.crossVectors(axis, normal);
    }
    if (screenUp && _up.dot(screenUp) < 0) {
        _right.negate();
        _up.negate();
    }
    return out.makeBasis(_right, _up, normal);
}
export const DEFAULT_INK_HALF = GLYPH_SIZE * 0.3;
export function axisLabelFont(root: Element | null = typeof document === 'undefined' ? null : document.documentElement): string {
    const stack = root ? getComputedStyle(root).getPropertyValue('--font-sans').trim() : '';
    return `700 ${FONT_TEXELS}px ${stack || "'Commonplace Gothic'"}`;
}
export function drawLetter(canvas: HTMLCanvasElement, char: string, font: string): {
    width: number;
    height: number;
} | null {
    const ctx = canvas.getContext('2d');
    if (!ctx)
        return null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = font;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const m = ctx.measureText(char);
    const ascent = m.actualBoundingBoxAscent || FONT_TEXELS * 0.5;
    const descent = m.actualBoundingBoxDescent || 0;
    const left = m.actualBoundingBoxLeft || 0;
    const right = m.actualBoundingBoxRight || FONT_TEXELS * 0.5;
    ctx.fillText(char, canvas.width / 2 + (left - right) / 2, canvas.height / 2 + (ascent - descent) / 2);
    return { width: left + right, height: ascent + descent };
}
export const ORIGIN = { x: 0, y: 0, z: 0 } as const;
export function worldUnitsPerPixelAtOrigin(camera: Camera, viewportHeightPx: number): number | null {
    return worldUnitsPerPixelAt(camera, viewportHeightPx, ORIGIN);
}
export function axisRaySegments(worldPerPx: number | null, inkHalfPx: number): {
    nearEnd: number;
    farStart: number;
} {
    if (worldPerPx === null)
        return { nearEnd: AXIS_LENGTH, farStart: AXIS_LENGTH };
    const half = inkHalfPx + GAP_PAD;
    return {
        nearEnd: Math.min(AXIS_LENGTH, Math.max(0, GLYPH_ALONG - half) * worldPerPx),
        farStart: Math.min(AXIS_LENGTH, (GLYPH_ALONG + half) * worldPerPx),
    };
}
export interface AxesFramePose {
    position: Vector3;
    quaternion: Quaternion;
}
export interface AxisObjects {
    near: (LineSegments | null)[];
    far: (LineSegments | null)[];
    dash: (LineDashedMaterial | null)[];
    stub: (LineSegments | null)[];
    negative: (LineSegments | null)[];
}
