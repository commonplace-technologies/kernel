/**
 * View drawings (https://github.com/commonplace-technologies/kernel/issues/345): a model drawn from a view direction as a
 * vector page, hidden surfaces removed, written by the paper model's
 * writers.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { draw, meshVerbContext, revolve } from '../kernelApi';
import { loadKernel } from '../kernelLoad';
import { pagesPDF, pageSVG } from './PaperOutput';
import type { PageLine } from './PaperCraft';
import type { PagePoint } from './PageCurves';
import { viewDrawing, type ViewDrawing } from './ViewDrawing';
import { VIEW_STYLES } from './ViewStyles';
import { poleOfInaccessibility, viewBasis } from './ViewGeometry';
import { modelOf } from '../Model';

type V3 = [number, number, number];
const ISO: V3 = [-1, 1, -0.8];

beforeAll(async () => {
    await loadKernel();
});

async function box(corners: readonly [V3, V3, V3, V3] = [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]], height = 1, mesh = new HalfEdgeMesh()): Promise<HalfEdgeMesh> {
    expect((await draw.cuboid(meshVerbContext(mesh), { base: { kind: 'rectangle', corners }, height })).ok).toBe(true);
    return mesh;
}

async function cylinder(center: V3 = [0, 0, 0], radius = 1, height = 2, mesh = new HalfEdgeMesh()): Promise<HalfEdgeMesh> {
    const rim: V3 = [center[0] + radius, center[1], center[2]];
    expect((await draw.cuboid(meshVerbContext(mesh), { base: { kind: 'sector', center, rim, normal: [0, 0, 1], sweepDegrees: 360 }, height })).ok).toBe(true);
    return mesh;
}

/** A layer's lines, without the solid shapes that widen their ends. */
const layer = (d: ViewDrawing, name: PageLine['layer']) => d.lines.filter((l) => l.layer === name && !l.fill);
const strokes = (d: ViewDrawing) => d.lines.filter((l) => !l.fill);
const toPage = (d: ViewDrawing, p: V3): PagePoint => {
    const { right, up, scale, origin } = d.view;
    return [origin[0] + scale * (p[0] * right[0] + p[1] * right[1] + p[2] * right[2]), origin[1] + scale * (p[0] * up[0] + p[1] * up[1] + p[2] * up[2])];
};
const ringArea = (r: readonly PagePoint[]) => {
    let a = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
    return a / 2;
};
/** Area a fill covers (even-odd: holes are rings wound the other way). */
const fillArea = (rings: readonly (readonly PagePoint[])[]) => Math.abs(rings.reduce((s, r) => s + ringArea(r), 0));

describe('viewDrawing — hidden surfaces removed, as vectors', () => {
    it('a box seen from the iso view: nine visible edges, the three behind it hidden, three faces showing', async () => {
        const mesh = await box();
        const omit = viewDrawing(mesh, { direction: ISO });
        expect(layer(omit, 'visible')).toHaveLength(9);
        expect(layer(omit, 'hidden')).toHaveLength(0);
        expect(strokes(omit).every((l) => l.points.length === 2)).toBe(true);
        const dashed = viewDrawing(mesh, { direction: ISO, hidden: 'dashed' });
        expect(layer(dashed, 'visible')).toHaveLength(9);
        expect(layer(dashed, 'hidden')).toHaveLength(3);
        // The three hidden edges are the three that meet at the corner farthest from the eye.
        const far = toPage(dashed, [0, 1, 0]);
        for (const l of layer(dashed, 'hidden')) {
            expect(l.points.some((p) => Math.hypot(p[0] - far[0], p[1] - far[1]) < 1e-9)).toBe(true);
        }
        expect(dashed.faces).toHaveLength(3);
        // Technical's faces are paper, evenly lit: white to a little gray, never darker than the 0.88 floor.
        expect(dashed.fills.length).toBeGreaterThan(0);
        for (const f of dashed.fills) expect(parseInt(f.color.slice(1, 3), 16)).toBeGreaterThanOrEqual(Math.floor(0.88 * 255));
    });

    it('fits the page and reports the projection', async () => {
        const mesh = await box();
        const d = viewDrawing(mesh, { direction: [0, 1, 0], page: { width: 100, height: 100, margin: 10 } });
        // Seen from the front, a 2 × 1 rectangle fitted into 80 × 80 millimeters: 80 wide, 40 high, centered.
        expect(d.width).toBe(100);
        expect(d.view.scale).toBeCloseTo(40, 12);
        const xs = strokes(d).flatMap((l) => l.points.map((p) => p[0])), ys = strokes(d).flatMap((l) => l.points.map((p) => p[1]));
        expect(Math.min(...xs)).toBeCloseTo(10, 9);
        expect(Math.max(...xs)).toBeCloseTo(90, 9);
        expect(Math.min(...ys)).toBeCloseTo(30, 9);
        expect(Math.max(...ys)).toBeCloseTo(70, 9);
        const fixed = viewDrawing(mesh, { direction: [0, 1, 0], page: { width: 100, height: 100 }, scale: 10 });
        expect(fixed.view.scale).toBe(10);
    });

    it('fills never overlap: the visible regions tile the box\'s outline, and each face is labeled inside its own', async () => {
        const mesh = await box();
        const d = viewDrawing(mesh, { direction: ISO, style: 'diagrammatic', faceColors: () => '#336699' });
        // The iso outline of the box is a hexagon: its area is the sum of the three faces' projected areas.
        const { forward } = viewBasis(ISO);
        const s2 = d.view.scale * d.view.scale;
        const expected = s2 * (2 * 1 * Math.abs(forward[2]) + 2 * 1 * Math.abs(forward[1]) + 1 * 1 * Math.abs(forward[0]));
        const regions = d.regions.reduce((s, r) => s + fillArea(r.rings), 0);
        expect(regions).toBeCloseTo(expected, 6);
        // One color: one fill, its rings the whole outline.
        expect(d.fills).toHaveLength(1);
        expect(fillArea(d.fills[0].rings)).toBeCloseTo(expected, 6);
        expect(d.fillBleed).toBeGreaterThan(0);
        for (const f of d.faces) {
            expect(f.clearance).toBeGreaterThan(0);
            const region = d.regions.find((r) => r.faceId === f.faceId)!;
            expect(region).toBeDefined();
            expect(f.area).toBeCloseTo(fillArea(region.rings), 9);
        }
    });

    it('one face drawn: the others are left out and hide nothing', async () => {
        const mesh = await box();
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 1))!;
        const bottom = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 0))!;
        const d = viewDrawing(mesh, { direction: ISO, faceIds: [bottom.id] });
        // Seen from above, the bottom is behind the box; drawn alone, all four of its edges show.
        expect(layer(d, 'visible')).toHaveLength(4);
        expect(d.faces.map((f) => f.faceId)).toEqual([bottom.id]);
        // The top drawn muted hides the bottom: seen from above, none of the bottom shows, and its edges are
        // the top's, drawn once, muted.
        const ghosted = viewDrawing(mesh, { direction: [0, 0, -1], faceIds: [bottom.id], ghostFaceIds: [top.id], hidden: 'dashed', style: 'diagrammatic', faceColors: () => '#ff0000' });
        expect(layer(ghosted, 'ghost')).toHaveLength(4);
        expect(layer(ghosted, 'visible')).toHaveLength(0);
        expect(ghosted.faces.map((f) => [f.faceId, f.ghost])).toEqual([[top.id, true]]);
        expect(ghosted.fills).toHaveLength(1);
        expect(ghosted.fills[0].color).not.toBe('#ff0000');
    });

    it('a box behind another is cut exactly where the front one covers it', async () => {
        const mesh = await box([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], 1);
        await box([[0.5, 3, 0.5], [1.5, 3, 0.5], [1.5, 4, 0.5], [0.5, 4, 0.5]], 2, mesh);
        // Seen from the front (looking along +y): the near box hides the lower left of the far one.
        const d = viewDrawing(mesh, { direction: [0, 1, 0], hidden: 'dashed' });
        const x1 = toPage(d, [1, 0, 0])[0], y1 = toPage(d, [0, 0, 1])[1];
        // The far box's left edge shows above the near box's top, from z = 1 up, and is hidden below.
        const leftX = toPage(d, [0.5, 0, 0])[0];
        const onLeft = (l: PageLine) => l.points.every((p) => Math.abs(p[0] - leftX) < 1e-9);
        const left = layer(d, 'visible').filter(onLeft);
        expect(left).toHaveLength(1);
        expect(Math.min(...left[0].points.map((p) => p[1]))).toBeCloseTo(y1, 9);
        expect(Math.max(...layer(d, 'hidden').filter(onLeft).flatMap((l) => l.points.map((p) => p[1])))).toBeCloseTo(y1, 9);
        // Its bottom edge is hidden from x = 0.5 to x = 1, and shows from x = 1.
        const bottomY = toPage(d, [0, 0, 0.5])[1];
        const onBottom = (l: PageLine) => l.points.every((p) => Math.abs(p[1] - bottomY) < 1e-9);
        const hidden = layer(d, 'hidden').filter(onBottom).flatMap((l) => l.points.map((p) => p[0]));
        const shown = layer(d, 'visible').filter(onBottom).flatMap((l) => l.points.map((p) => p[0]));
        expect(Math.min(...hidden)).toBeCloseTo(leftX, 9);
        expect(Math.max(...hidden)).toBeCloseTo(x1, 9);
        expect(Math.min(...shown)).toBeCloseTo(x1, 9);
    });

    it('a cylinder from the front: its silhouettes are its exact extreme rulings', async () => {
        const mesh = await cylinder([0, 0, 0], 1, 2);
        const d = viewDrawing(mesh, { direction: [0, 1, 0] });
        const sil = layer(d, 'silhouette');
        expect(sil).toHaveLength(2);
        const xs = sil.map((l) => l.points[0][0]).sort((a, b) => a - b);
        expect(xs[0]).toBeCloseTo(toPage(d, [-1, 0, 0])[0], 9);
        expect(xs[1]).toBeCloseTo(toPage(d, [1, 0, 0])[0], 9);
        for (const l of sil) {
            expect(l.curve?.kind).toBe('line');
            expect(Math.abs(l.points[0][0] - l.points[1][0])).toBeLessThan(1e-9);
            expect(Math.abs(l.points[0][1] - l.points[1][1])).toBeCloseTo(2 * d.view.scale, 6);
        }
    });

    it('a cylinder from an oblique view: exact rulings, the top rim a whole ellipse, the bottom rim half shown', async () => {
        const mesh = await cylinder([0, 0, 0], 1, 2);
        const d = viewDrawing(mesh, { direction: ISO, hidden: 'dashed' });
        const sil = layer(d, 'silhouette');
        expect(sil).toHaveLength(2);
        // Each silhouette is a ruling: vertical on the page, at the rim's tangent from the view.
        const { right } = viewBasis(ISO);
        const half = Math.hypot(right[0], right[1]) * d.view.scale;
        const center = toPage(d, [0, 0, 0])[0];
        for (const l of sil) {
            expect(l.curve?.kind).toBe('line');
            expect(Math.abs(Math.abs(l.points[0][0] - center) - half)).toBeLessThan(1e-9);
        }
        const rims = layer(d, 'visible').filter((l) => l.curve?.kind === 'ellipse');
        const sweeps = rims.map((l) => (l.curve as { sweepDegrees: number }).sweepDegrees).map((s) => Math.abs(s)).sort((a, b) => a - b);
        expect(sweeps).toHaveLength(2);
        expect(sweeps[0]).toBeCloseTo(180, 4);
        expect(sweeps[1]).toBeCloseTo(360, 10);
        // The bottom rim's back half, hidden, is the other half.
        const hiddenRim = layer(d, 'hidden').filter((l) => l.curve?.kind === 'ellipse');
        expect(hiddenRim).toHaveLength(1);
        expect(Math.abs((hiddenRim[0].curve as { sweepDegrees: number }).sweepDegrees)).toBeCloseTo(180, 4);
        // The ellipse passes through the polyline it stands for.
        for (const l of rims) {
            const c = l.curve as { center: PagePoint; axisU: PagePoint; axisV: PagePoint; startDegrees: number; sweepDegrees: number };
            const at = (t: number): PagePoint => {
                const th = (c.startDegrees + t * c.sweepDegrees) * Math.PI / 180;
                return [c.center[0] + Math.cos(th) * c.axisU[0] + Math.sin(th) * c.axisV[0], c.center[1] + Math.cos(th) * c.axisU[1] + Math.sin(th) * c.axisV[1]];
            };
            expect(Math.hypot(at(0)[0] - l.points[0][0], at(0)[1] - l.points[0][1])).toBeLessThan(1e-9);
        }
    });

    it('a cone: its silhouettes are rulings through the tip', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        expect((await draw.line(ctx, { points: [[0, 0, 0], [1, 0, 0], [0, 0, 2]], closed: true })).ok).toBe(true);
        const faceId = [...mesh.faces.keys()][0];
        expect((await revolve(ctx, { profile: { kind: 'face', faceId }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 })).ok).toBe(true);
        const d = viewDrawing(mesh, { direction: [0, 1, -0.3] });
        const tip = toPage(d, [0, 0, 2]);
        const sil = layer(d, 'silhouette');
        expect(sil).toHaveLength(2);
        for (const l of sil) {
            expect(l.points.some((p) => Math.hypot(p[0] - tip[0], p[1] - tip[1]) < 1e-6)).toBe(true);
        }
    });

    it('paper faces: lit in steps of light, the same for the same input', async () => {
        const mesh = await cylinder([0, 0, 0], 1, 2);
        const d = viewDrawing(mesh, { direction: ISO });
        const colors = new Set(d.fills.map((f) => f.color));
        expect(colors.size).toBeGreaterThan(1);
        expect(colors.size).toBeLessThanOrEqual(4);
        expect(d.fills.every((f) => /^#[0-9a-f]{6}$/.test(f.color))).toBe(true);
        expect(JSON.stringify(viewDrawing(mesh, { direction: ISO }))).toBe(JSON.stringify(d));
    });

    it('several bodies, each placed by a matrix: one drawing of the assembly', async () => {
        const part = await cylinder([0, 0, 0], 0.5, 1);
        const shift = (x: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];
        const d = viewDrawing([{ model: modelOf(part) }, { model: modelOf(part), matrix: shift(3), ghost: true }], { direction: [0, 1, 0] });
        // From the front, two rectangles: the first drawn, the second muted.
        const xs = layer(d, 'silhouette').map((l) => l.points[0][0]).sort((a, b) => a - b);
        expect(xs).toHaveLength(2);
        expect(xs[0]).toBeCloseTo(toPage(d, [-0.5, 0, 0])[0], 9);
        expect(xs[1]).toBeCloseTo(toPage(d, [0.5, 0, 0])[0], 9);
        const ghost = layer(d, 'ghost').flatMap((l) => l.points.map((p) => p[0]));
        expect(Math.min(...ghost)).toBeCloseTo(toPage(d, [2.5, 0, 0])[0], 9);
        expect(Math.max(...ghost)).toBeCloseTo(toPage(d, [3.5, 0, 0])[0], 9);
        expect(new Set(d.faces.map((f) => f.body))).toEqual(new Set([0, 1]));
    });

    it('nothing to draw: an empty page', () => {
        const d = viewDrawing(new HalfEdgeMesh(), { direction: ISO });
        expect(d.lines).toEqual([]);
        expect(d.faces).toEqual([]);
        expect(d.width).toBe(297);
    });

    it('writes through the paper model\'s writers: SVG layers and a PDF (the DXF package\'s test writes its DXF)', async () => {
        const mesh = await cylinder([0, 0, 0], 1, 2);
        const d = viewDrawing(mesh, { direction: ISO, hidden: 'dashed' });
        const svg = pageSVG(d);
        for (const l of ['visible', 'silhouette', 'hidden', 'color']) expect(svg).toContain(`id="layer-${l}"`);
        expect(svg).toContain('stroke-dasharray');
        const pdf = pagesPDF([d, d], 'Views');
        expect(pdf.startsWith('%PDF-1.4')).toBe(true);
        expect(pdf).toContain('/Count 2');
        expect(pdf).toContain(' B*');
    });
});

describe('viewDrawing — the House display styles', () => {
    const pens = (d: ViewDrawing) => d.pens!;

    it('Technical: black ink at the House pens, hidden edges dashed 12 d / 3 d on the hair pen, each edge widened at its ends', async () => {
        const mesh = await box();
        const d = viewDrawing(mesh, { direction: ISO, hidden: 'dashed' });
        expect(pens(d).visible).toEqual({ width: 0.35, color: '#000000', dash: [] });
        expect(pens(d).silhouette!.width).toBe(0.35);
        // Round caps add a pen to each dash: 11 d drawn reads 12 d, 4 d of gap reads 3 d.
        expect(pens(d).hidden!.width).toBe(0.18);
        expect(pens(d).hidden!.dash.map((x) => x / 0.18)).toEqual([11, 4].map((x) => expect.closeTo(x, 12)));
        // Nine visible edges, each widened at both ends: eighteen solid ends, each at an edge's end, 1.35 pens across.
        const ends = d.lines.filter((l) => l.fill);
        expect(ends).toHaveLength(18);
        expect(ends.every((l) => l.layer === 'visible')).toBe(true);
        for (const e of ends) {
            const xs = e.points.map((p) => p[0]), ys = e.points.map((p) => p[1]);
            const across = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
            expect(across).toBeGreaterThanOrEqual(1.35 * 0.35 - 1e-9);
        }
        // Hidden edges are never widened, and neither is an end where something in front cuts a line.
        expect(viewDrawing(mesh, { direction: ISO, style: { ...VIEW_STYLES.technical, vertexEmphasis: false } }).lines.some((l) => l.fill)).toBe(false);
    });

    it('an edge cut off by a body in front widens only at its true end', async () => {
        const mesh = await box([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], 1);
        await box([[0.5, 3, 0.5], [1.5, 3, 0.5], [1.5, 4, 0.5], [0.5, 4, 0.5]], 2, mesh);
        const d = viewDrawing(mesh, { direction: [0, 1, 0] });
        // The far box's left edge shows from z = 1 up to its top: one end widened, at the top.
        const leftX = toPage(d, [0.5, 0, 0])[0], topY = toPage(d, [0, 0, 2.5])[1];
        const ends = d.lines.filter((l) => l.fill && l.points.every((p) => Math.abs(p[0] - leftX) < 0.5));
        expect(ends.length).toBeGreaterThan(0);
        expect(ends.every((l) => l.points.some((p) => Math.abs(p[1] - topY) < 0.5))).toBe(true);
    });

    it('Sketching: wobbled lines that overshoot, the same every time; no exact curves, no widened ends', async () => {
        const mesh = await cylinder([0, 0, 0], 1, 2);
        const exact = viewDrawing(mesh, { direction: ISO });
        const d = viewDrawing(mesh, { direction: ISO, style: 'sketching' });
        expect(d.lines.some((l) => l.fill || l.curve)).toBe(false);
        expect(layer(d, 'visible')).toHaveLength(layer(exact, 'visible').length);
        // Each line stays within the wobble of its exact path: half the roughness, the bow and the overshoot.
        const near = (p: PagePoint) => exact.lines.some((l) => l.points.some((q, i) => {
            const r = l.points[i + 1] ?? q;
            const dx = r[0] - q[0], dy = r[1] - q[1], l2 = dx * dx + dy * dy;
            const u = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - q[0]) * dx + (p[1] - q[1]) * dy) / l2)) : 0;
            return Math.hypot(p[0] - q[0] - u * dx, p[1] - q[1] - u * dy) <= 0.5;
        }));
        expect(d.lines.every((l) => l.points.every(near))).toBe(true);
        expect(JSON.stringify(viewDrawing(mesh, { direction: ISO, style: 'sketching' }))).toBe(JSON.stringify(d));
    });

    it('CAD: every line a hairline, each body in its own categorical color', async () => {
        const part = await box([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], 1);
        const shift = (x: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];
        const d = viewDrawing([{ model: modelOf(part) }, { model: modelOf(part), matrix: shift(2) }, { model: modelOf(part), matrix: shift(4), color: '#123456' }], { direction: ISO, style: 'cad' });
        expect(pens(d).visible!.width).toBe(0);
        const colors = new Set(layer(d, 'visible').map((l) => l.color));
        expect(colors).toEqual(new Set([VIEW_STYLES.cad.entityColors[0], VIEW_STYLES.cad.entityColors[1], '#123456']));
        const svg = pageSVG(d);
        expect(svg).toContain('vector-effect="non-scaling-stroke"');
        expect(svg).toContain(`stroke="${VIEW_STYLES.cad.entityColors[1]}"`);
        expect(pagesPDF([d])).toContain(' 0 w ');
    });

    it('Diagrammatic: the heavier object pen over each face\'s own color, unlit', async () => {
        const mesh = await cylinder([0, 0, 0], 1, 2);
        const d = viewDrawing(mesh, { direction: ISO, style: 'diagrammatic', faceColors: () => '#3f90da' });
        expect(pens(d).visible!.width).toBe(0.5);
        expect(d.fills.map((f) => f.color)).toEqual(['#3f90da']);
        // A face with no color of its own is paper.
        expect(viewDrawing(mesh, { direction: ISO, style: 'diagrammatic' }).fills.map((f) => f.color)).toEqual(['#ffffff']);
    });

    it('a style of your own: any pens, ink and faces', async () => {
        const mesh = await box();
        const style = { ...VIEW_STYLES.technical, name: 'Blueline', ink: '#1d4e89', pen: { hair: 0.1, object: 0.2, frame: 0.4 }, vertexEmphasis: false, faces: 'none' as const };
        const d = viewDrawing(mesh, { direction: ISO, style });
        expect(pens(d).visible).toEqual({ width: 0.2, color: '#1d4e89', dash: [] });
        expect(d.fills).toEqual([]);
        expect(pageSVG(d)).toContain('stroke="#1d4e89" stroke-width="0.2"');
    });
});

describe('poleOfInaccessibility', () => {
    it('is the center of a square, and of a square ring\'s band', () => {
        const square: PagePoint[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
        const p = poleOfInaccessibility([square], 1e-3);
        expect(p.at[0]).toBeCloseTo(5, 2);
        expect(p.at[1]).toBeCloseTo(5, 2);
        expect(p.clearance).toBeCloseTo(5, 2);
        const hole: PagePoint[] = [[2, 2], [2, 8], [8, 8], [8, 2]];
        const ring = poleOfInaccessibility([square, hole], 1e-3);
        // In a corner of the frame: as far from both outer sides as from the hole's corner.
        expect(ring.clearance).toBeCloseTo((2 * Math.SQRT2) / (1 + Math.SQRT2), 2);
    });
});
