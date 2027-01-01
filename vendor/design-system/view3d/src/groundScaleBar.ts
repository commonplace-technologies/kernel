import { BufferGeometry, CanvasTexture, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, PlaneGeometry, type Intersection, type Material, type Object3D, type Raycaster, } from 'three';
import { type GroundScaleBarLayout } from './groundScaleBarLayout';
import { groundScaleBarFillMaterial, groundScaleBarLineMaterial } from './groundScaleBarMaterials';
export const GROUND_SCALE_BAR_WIDTH_RATIO = 0.06;
export const GROUND_SCALE_BAR_TICK_OVERHANG_RATIO = 0.025;
export const GROUND_SCALE_BAR_LABEL_PX = 10;
export const GROUND_SCALE_BAR_LABEL_GAP_PX = 3;
const LABEL_CANVAS_W = 512;
const LABEL_CANVAS_H = 64;
const LABEL_FONT_TEXELS = 48;
const DIGIT_HEIGHT_EM = 0.72;
export const GROUND_SCALE_BAR_LAYER = 31;
export const GROUND_SCALE_BAR_SETTLE_MS = 150;
export const GROUND_SCALE_BAR_FADE_MS = 200;
const MAX_TICKS = 6;
export function groundScaleBarRaycast(_raycaster: Raycaster, _intersects: Intersection[]): void {
}
export interface GroundScaleBarGeometries {
    ink: BufferGeometry;
    paper: BufferGeometry;
    lines: BufferGeometry;
}
export function quad(out: number[], x0: number, x1: number, y0: number, y1: number) {
    out.push(x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y0, 0, x1, y1, 0, x0, y1, 0);
}
export function groundScaleBarCells(segments: number): number[] {
    const major = 1 / segments;
    const cells = [0, major / 4, major / 2];
    for (let i = 1; i <= segments; i++)
        cells.push(i === segments ? 1 : i * major);
    return cells;
}
export function buildGroundScaleBarGeometry(segments: number, g: GroundScaleBarGeometries): void {
    const h = GROUND_SCALE_BAR_WIDTH_RATIO / 2;
    const o = h + GROUND_SCALE_BAR_TICK_OVERHANG_RATIO;
    const ink: number[] = [];
    const paper: number[] = [];
    const cells = groundScaleBarCells(segments);
    for (let i = 0; i < cells.length - 1; i++) {
        const [x0, x1] = [cells[i], cells[i + 1]];
        quad(i % 2 === 0 ? paper : ink, x0, x1, 0, h);
        quad(i % 2 === 0 ? ink : paper, x0, x1, -h, 0);
    }
    const lines: number[] = [0, -h, 0, 1, -h, 0, 0, h, 0, 1, h, 0];
    for (let i = 0; i <= segments; i++)
        lines.push(i / segments, -h, 0, i / segments, o, 0);
    g.ink.setAttribute('position', new Float32BufferAttribute(ink, 3));
    g.paper.setAttribute('position', new Float32BufferAttribute(paper, 3));
    g.lines.setAttribute('position', new Float32BufferAttribute(lines, 3));
    for (const geo of [g.ink, g.paper, g.lines])
        geo.computeBoundingSphere();
}
export function groundScaleBarLabelTexts(layout: GroundScaleBarLayout): string[] {
    const n = layout.ticks.length - 1;
    return layout.ticks.map((t, i) => t.label && i === n && layout.unitTag ? `${t.label} ${layout.unitTag}` : t.label);
}
export function groundScaleBarLabelFont(root: Element | null = typeof document === 'undefined' ? null : document.documentElement): string {
    const stack = root ? getComputedStyle(root).getPropertyValue('--font-sans').trim() : '';
    return `400 ${LABEL_FONT_TEXELS}px ${stack || "'Commonplace Gothic'"}`;
}
export function drawLabel(canvas: HTMLCanvasElement, text: string, font: string): void {
    const ctx = canvas.getContext('2d');
    if (!ctx)
        return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!text)
        return;
    ctx.font = font;
    (ctx as CanvasRenderingContext2D & {
        fontVariantNumeric?: string;
    }).fontVariantNumeric = 'tabular-nums';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const m = ctx.measureText(text);
    const ascent = m.actualBoundingBoxAscent || LABEL_FONT_TEXELS * DIGIT_HEIGHT_EM;
    const descent = m.actualBoundingBoxDescent || 0;
    ctx.fillText(text, canvas.width / 2, canvas.height / 2 + (ascent - descent) / 2);
}
export function groundScaleBarFittingLabels(texts: readonly string[], widthsPx: readonly number[], spacingPx: number): string[] {
    const n = texts.length - 1;
    const present = texts.map((t, i) => (t ? i : -1)).filter((i) => i >= 0);
    const fits = (keep: number[]) => keep.every((i, k) => k === 0 || (i - keep[k - 1]) * spacingPx >= (widthsPx[i] + widthsPx[keep[k - 1]]) / 2 + GROUND_SCALE_BAR_LABEL_GAP_PX * 2);
    const alternate = present.filter((i) => (i % 2 === 0 && i !== n - 1) || i === n);
    const middle = n % 2 === 0 ? [0, n / 2, n] : [0, n];
    const keep = [present, alternate, middle.filter((i) => present.includes(i)), [0, n].filter((i) => present.includes(i))]
        .find(fits) ?? [0, n];
    const kept = new Set(keep);
    return texts.map((t, i) => (kept.has(i) ? t : ''));
}
export function groundScaleBarLabelPlacement(layout: GroundScaleBarLayout): {
    width: number;
    height: number;
    y: number;
} {
    const L = layout.worldLength;
    const pxPerWorld = Math.max(layout.pxPerWorld, layout.pxPerWorldAcross);
    const pxPerTexel = GROUND_SCALE_BAR_LABEL_PX / (LABEL_FONT_TEXELS * DIGIT_HEIGHT_EM);
    const width = (LABEL_CANVAS_W * pxPerTexel) / pxPerWorld / L;
    const height = (LABEL_CANVAS_H * pxPerTexel) / pxPerWorld / L;
    const tickEnd = GROUND_SCALE_BAR_WIDTH_RATIO / 2 + GROUND_SCALE_BAR_TICK_OVERHANG_RATIO;
    const gap = GROUND_SCALE_BAR_LABEL_GAP_PX / pxPerWorld / L;
    const digits = GROUND_SCALE_BAR_LABEL_PX / pxPerWorld / L;
    return { width, height, y: tickEnd + gap + digits / 2 };
}
export interface BarSlot {
    group: Group;
    geometries: GroundScaleBarGeometries;
    materials: {
        ink: MeshBasicMaterial;
        paper: MeshBasicMaterial;
        lines: LineBasicMaterial;
    };
    labels: Mesh[];
    layout: GroundScaleBarLayout | null;
    segments: number;
}
export function createSlot(labelGeometry: PlaneGeometry): BarSlot {
    const geometries: GroundScaleBarGeometries = {
        ink: new BufferGeometry(),
        paper: new BufferGeometry(),
        lines: new BufferGeometry(),
    };
    const materials = {
        ink: groundScaleBarFillMaterial(),
        paper: groundScaleBarFillMaterial(),
        lines: groundScaleBarLineMaterial(),
    };
    const ink = new Mesh(geometries.ink, materials.ink);
    const paper = new Mesh(geometries.paper, materials.paper);
    const lines = new LineSegments(geometries.lines, materials.lines);
    ink.userData.groundScaleBarPart = 'ink';
    paper.userData.groundScaleBarPart = 'paper';
    lines.userData.groundScaleBarPart = 'lines';
    const labels = Array.from({ length: MAX_TICKS }, () => {
        const canvas = document.createElement('canvas');
        canvas.width = LABEL_CANVAS_W;
        canvas.height = LABEL_CANVAS_H;
        const material = groundScaleBarFillMaterial(new CanvasTexture(canvas));
        const mesh = new Mesh(labelGeometry, material);
        mesh.userData.groundScaleBarPart = 'label';
        mesh.userData.text = '';
        mesh.visible = false;
        return mesh;
    });
    const group = new Group();
    group.userData.groundScaleBarSlot = true;
    group.visible = false;
    for (const o of [paper, ink, lines, ...labels] as Object3D[]) {
        o.raycast = groundScaleBarRaycast;
        o.layers.set(GROUND_SCALE_BAR_LAYER);
        o.frustumCulled = false;
        o.renderOrder = 1;
        group.add(o);
    }
    return { group, geometries, materials, labels, layout: null, segments: 0 };
}
export function disposeSlot(slot: BarSlot): void {
    for (const g of Object.values(slot.geometries))
        g.dispose();
    for (const m of Object.values(slot.materials) as Material[])
        m.dispose();
    for (const mesh of slot.labels) {
        const material = mesh.material as MeshBasicMaterial;
        material.map?.dispose();
        material.dispose();
    }
}
export function slotMaterials(slot: BarSlot): (MeshBasicMaterial | LineBasicMaterial)[] {
    return [
        slot.materials.ink,
        slot.materials.paper,
        slot.materials.lines,
        ...slot.labels.map((m) => m.material as MeshBasicMaterial),
    ];
}
export function setSlotOpacity(slot: BarSlot, opacity: number): void {
    for (const m of slotMaterials(slot))
        m.opacity = opacity;
    slot.group.visible = opacity > 0 && slot.layout !== null;
}
export function fitLabels(texts: string[], layout: GroundScaleBarLayout, font: string): string[] {
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx)
        return texts;
    ctx.font = font;
    const pxPerTexel = (GROUND_SCALE_BAR_LABEL_PX / (LABEL_FONT_TEXELS * DIGIT_HEIGHT_EM))
        * (layout.pxPerWorld / Math.max(layout.pxPerWorld, layout.pxPerWorldAcross));
    const widths = texts.map((t) => (t ? ctx.measureText(t).width * pxPerTexel : 0));
    const spacingPx = (layout.worldLength * layout.pxPerWorld) / (layout.ticks.length - 1);
    return groundScaleBarFittingLabels(texts, widths, spacingPx);
}
export function clearSlot(slot: BarSlot): void {
    slot.layout = null;
    setSlotOpacity(slot, 0);
}
export function applyLayout(slot: BarSlot, layout: GroundScaleBarLayout): void {
    slot.layout = layout;
    if (layout.segments !== slot.segments) {
        buildGroundScaleBarGeometry(layout.segments, slot.geometries);
        slot.segments = layout.segments;
        slot.group.userData.geometryBuilds = ((slot.group.userData.geometryBuilds as number) ?? 0) + 1;
    }
    const angle = layout.axis === 'x'
        ? (layout.sign > 0 ? 0 : Math.PI)
        : (layout.sign > 0 ? Math.PI / 2 : -Math.PI / 2);
    const away = layout.anchor.y < 0 ? -1 : 1;
    slot.group.position.set(layout.anchor.x, layout.anchor.y, 0);
    slot.group.rotation.set(0, 0, angle);
    slot.group.scale.set(layout.worldLength, layout.worldLength * away, 1);
    const place = groundScaleBarLabelPlacement(layout);
    const font = groundScaleBarLabelFont();
    const texts = fitLabels(groundScaleBarLabelTexts(layout), layout, font);
    slot.labels.forEach((mesh, i) => {
        const text = texts[i] ?? '';
        const tick = layout.ticks[i];
        mesh.visible = Boolean(text && tick);
        if (mesh.userData.text !== text) {
            mesh.userData.text = text;
            const map = (mesh.material as MeshBasicMaterial).map as CanvasTexture;
            drawLabel(map.image as HTMLCanvasElement, text, font);
            map.needsUpdate = true;
        }
        if (!tick)
            return;
        mesh.position.set(tick.fraction, place.y, 0);
        mesh.scale.set(place.width, place.height * away, 1);
    });
}
