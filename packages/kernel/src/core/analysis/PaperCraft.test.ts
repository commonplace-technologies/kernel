/**
 * ADR-112 P0–P2: a paper model of a set of faces — seams numbered on both
 * sides, glue flaps on straight seams, parts laid out on real paper at a
 * real scale, written as layered SVG and PDF.
 */
import { describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { piecesOverlap } from './FlatPageGeometry';
import type { FlapSide } from './PaperFlaps';
import type { FlatPiece } from './FlatPattern';
import { paperModel, type PageDrawing } from './PaperCraft';
import { convexHull, layoutPages, minAreaRotation, paperSize, toPage } from './PaperLayout';
import { pagesPDF, pageSVG } from './PaperOutput';
import { numberPaperModel } from './PaperSeams';
import { unfoldFaces } from './Unfolding';

function box(mesh: HalfEdgeMesh, x: number, size = 1): void {
    addPolygonPrismShell(mesh, [
        new Vector3(x, 0, 0), new Vector3(x + size, 0, 0), new Vector3(x + size, size, 0), new Vector3(x, size, 0),
    ], size);
}

function cube(size = 1): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    box(mesh, 0, size);
    return mesh;
}

function shape(ring: readonly (readonly [number, number])[]): FlatPiece {
    return { faceId: '', loops: [ring.map(([x, y]) => new Vector2(x, y))], rulings: [], anchors: new Map(), kind: 'planar', exact: true };
}

describe('PaperSeams — edge IDs and part numbers (ADR-112 P1)', () => {
    it('a cube net has seven seams, each numbered once and found on both sides', () => {
        const mesh = cube();
        const pattern = unfoldFaces(mesh);
        const n = numberPaperModel(mesh, pattern);
        // Twelve edges, five folded: seven cut and joined when built.
        expect(n.seams).toHaveLength(7);
        expect(n.seams.map((s) => s.id).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
        for (const s of n.seams) {
            const [a, b] = s.sides.map((r) => pattern.islands[r.island].pieces[r.piece].edges[r.edge]);
            expect(a.role).toBe('cut');
            expect(b.role).toBe('cut');
            // The two sides are the two halves of one model edge.
            expect(mesh.halfEdges.get(a.halfEdgeId)!.twin!.id).toBe(b.halfEdgeId);
            expect(s.straight).toBe(true);
        }
        expect(n.parts).toEqual([1]);
    });

    it('keeps numbers it is given back, and gives a new seam the lowest free number', () => {
        const mesh = cube();
        const pattern = unfoldFaces(mesh);
        const first = numberPaperModel(mesh, pattern);
        const [s1, s2, s3] = first.seams;
        const previous = new Map<string, number>([[s1.key, 40], [s2.key, 1], ['gone|edge', 2]]);
        void s3;
        const again = numberPaperModel(mesh, pattern, { seamIds: previous });
        const byKey = new Map(again.seams.map((s) => [s.key, s.id]));
        expect(byKey.get(s1.key)).toBe(40);
        expect(byKey.get(s2.key)).toBe(1);
        // The rest fill from the lowest free number; a vanished seam's 2 is free.
        const rest = again.seams.filter((s) => s.key !== s1.key && s.key !== s2.key).map((s) => s.id);
        expect(rest).toEqual([2, 3, 4, 5, 6]);
        // Re-deriving with the returned record changes nothing.
        const third = numberPaperModel(mesh, pattern, { seamIds: again.seamIds, partIds: again.partIds });
        expect(third.seams.map((s) => s.id)).toEqual(again.seams.map((s) => s.id));
    });

    it('two separate boxes are two parts, numbered 1 and 2', () => {
        const mesh = new HalfEdgeMesh();
        box(mesh, 0);
        box(mesh, 3);
        const n = numberPaperModel(mesh, unfoldFaces(mesh));
        expect(n.parts).toEqual([1, 2]);
        expect(n.seams).toHaveLength(14);
    });
});

describe('PaperFlaps — glue flaps (ADR-112 P2)', () => {
    it('every seam of a cube takes one flap, outside its piece, crossing nothing', () => {
        const mesh = cube();
        const model = paperModel(mesh, undefined, { scale: 0.05 });
        expect(model.flaps.flaps).toHaveLength(7);
        expect(model.flaps.dropped).toEqual([]);
        const pieces = model.pattern.islands[0].pieces.map((p) => shape(p.loops[0]));
        const flaps = model.flaps.flaps.map((f) => shape(f.outline));
        for (const [i, f] of flaps.entries()) {
            for (const p of pieces) expect(piecesOverlap(f, p, 1e-9)).toBe(false);
            for (const [j, g] of flaps.entries()) if (i !== j) expect(piecesOverlap(f, g, 1e-9)).toBe(false);
        }
        // 6 mm deep at 1:20 is 0.12 model units, unless shrunk to clear the net.
        for (const fl of model.flaps.flaps) {
            const [a, b, c] = fl.outline;
            const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
            const depth = Math.abs(((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / len);
            expect(depth).toBeCloseTo(fl.shrunk ? depth : 0.12, 9);
            expect(depth).toBeLessThanOrEqual(0.12 + 1e-12);
        }
    });

    it('a seam can be given no flap, or its flap on a chosen side', () => {
        const mesh = cube();
        const base = paperModel(mesh, undefined, { scale: 0.05 });
        const [s1, s2] = base.numbering.seams;
        const onS2 = base.flaps.flaps.find((f) => f.seamKey === s2.key)!;
        const other = onS2.side === s2.sides[0] ? 1 : 0;
        const model = paperModel(mesh, undefined, { scale: 0.05, flaps: { sides: new Map<string, FlapSide>([[s1.key, 'none'], [s2.key, other as 0 | 1]]) } });
        expect(model.flaps.flaps.find((f) => f.seamKey === s1.key)).toBeUndefined();
        expect(model.flaps.flaps.find((f) => f.seamKey === s2.key)!.side).toEqual(s2.sides[other]);
    });

    it('round a hexagonal cap the flaps alternate between the cap and the band', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, [...Array(6)].map((_, i) => new Vector3(Math.cos((i * Math.PI) / 3), Math.sin((i * Math.PI) / 3), 0)), 2);
        const model = paperModel(mesh, undefined, { scale: 0.05 });
        expect(model.flaps.dropped).toEqual([]);
        const pieces = model.pattern.islands[0].pieces;
        // The piece with most seams is a cap: no more than half its rim's flaps are on it.
        const count = new Map<number, number>();
        for (const s of model.numbering.seams) for (const r of s.sides) count.set(r.piece, (count.get(r.piece) ?? 0) + 1);
        const [cap, seamsOnCap] = [...count].sort((a, b) => b[1] - a[1])[0];
        expect(pieces[cap].edges).toHaveLength(6);
        const onCap = model.flaps.flaps.filter((f) => f.side.piece === cap).length;
        expect(onCap).toBeLessThanOrEqual(Math.ceil(seamsOnCap / 2));
        expect(onCap).toBeGreaterThanOrEqual(Math.floor(seamsOnCap / 2));
    });

    it('flaps can be switched off', () => {
        const model = paperModel(cube(), undefined, { scale: 0.05, flaps: false });
        expect(model.flaps.flaps).toEqual([]);
    });
});

describe('PaperLayout — paper, pages and auto layout (ADR-112 P0)', () => {
    it('turns an outline to its smallest bounding rectangle, long side along x', () => {
        // A 4 × 1 rectangle at 30°.
        const r = Math.PI / 6;
        const pts = [[0, 0], [4, 0], [4, 1], [0, 1]].map(([x, y]) => [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)] as [number, number]);
        const m = minAreaRotation(pts);
        expect(m.width).toBeCloseTo(4, 9);
        expect(m.height).toBeCloseTo(1, 9);
        expect(convexHull(pts)).toHaveLength(4);
    });

    it('paper sizes are millimeters, turned as asked', () => {
        expect(paperSize({ size: 'A4' })).toEqual({ width: 210, height: 297 });
        expect(paperSize({ size: 'A4', orientation: 'landscape' })).toEqual({ width: 297, height: 210 });
        expect(paperSize({ size: 'Letter' })).toEqual({ width: 215.9, height: 279.4 });
    });

    it('a fitted scale is the largest standard one at which the cube fits an A4 page', () => {
        const model = paperModel(cube());
        // The net is 4 × 3 units: 1:10 is 400 mm (too big), 1:20 is 200 × 150 mm.
        expect(model.scale).toBeCloseTo(1 / 20, 12);
        expect(model.layout.pages).toHaveLength(1);
        expect(model.layout.tiled).toEqual([]);
        expectPartsOnPaper(model.pages[0], model);
    });

    it('packs many small parts onto one page, none overlapping or off the printable area', () => {
        const mesh = new HalfEdgeMesh();
        for (let i = 0; i < 6; i++) box(mesh, 3 * i, 0.2);
        // Each net is 0.8 × 0.6 units: at 1:10, 80 × 60 mm, so all six fit one A4 page.
        const model = paperModel(mesh, undefined, { scale: 1 / 10 });
        expect(model.pattern.islands).toHaveLength(6);
        expect(model.layout.pages.length).toBe(1);
        for (const page of model.pages) expectPartsOnPaper(page, model);
        // No two parts' outlines overlap.
        const outlines = model.layout.pages[0].parts.map((at) => shape(convexHull(partOutline(model, at.part).map((p) => toPage(p, at)))));
        for (let i = 0; i < outlines.length; i++) for (let j = i + 1; j < outlines.length; j++) {
            expect(piecesOverlap(outlines[i], outlines[j], 1e-6)).toBe(false);
        }
    });

    it('a part too big for a page is tiled over several, each tile clipped to the printable area', () => {
        const model = paperModel(cube(), undefined, { scale: 1, flaps: false });
        expect(model.layout.tiled).toEqual([0]);
        // 4000 × 3000 mm on A4 (190 × 277 printable, 10 mm overlap).
        const pages = model.layout.pages;
        const tile = pages[0].tile!;
        expect(tile.columnCount * tile.rowCount).toBe(pages.length);
        expect(tile.columnCount).toBe(Math.ceil((3000 - 10) / 180));
        expect(tile.rowCount).toBe(Math.ceil((4000 - 10) / 267));
        expect([tile.col, tile.cols, tile.rows]).toEqual([tile.column, tile.columnCount, tile.rowCount]);
        for (const p of model.pages) expect(p.clip).toEqual({ x: 10, y: 10, width: 190, height: 277 });
    });

    it('layoutPages puts the largest part first and opens a page only when nothing fits', () => {
        const square = (s: number) => [[0, 0], [s, 0], [s, s], [0, s]] as [number, number][];
        const layout = layoutPages([square(100), square(150), square(100)], 1, { size: 'A4', margin: 10, gap: 4 });
        // 150 on page 1 leaves 190 × 123 below it: one 100 fits there, the other needs page 2.
        expect(layout.pages).toHaveLength(2);
        expect(layout.pages[0].parts.map((p) => p.part).sort()).toEqual([0, 1]);
    });
});

describe('PaperOutput — layered SVG and PDF (ADR-112 D7)', () => {
    it('a page SVG is millimeter-sized with a layer per line type and every seam numbered on both sides', () => {
        const model = paperModel(cube());
        const svg = pageSVG(model.pages[0]);
        expect(svg).toContain('width="210mm" height="297mm" viewBox="0 0 210 297"');
        for (const layer of ['cut', 'mountain', 'text']) expect(svg).toContain(`data-layer="${layer}"`);
        expect(svg.match(/data-text="edge-id"/g)).toHaveLength(14);
        expect(svg.match(/data-text="part"/g)).toHaveLength(1);
        // Five folds of 90° (each drawn once) and seven flap folds.
        expect(svg.match(/data-fold-degrees="90"/g)).toHaveLength(5);
        expect(svg.match(/data-flap=""/g)).toHaveLength(7);
        expect(svg.match(/data-text="angle"/g)).toHaveLength(5);
    });

    it('each edge ID sits inside its piece, beside its seam', () => {
        const model = paperModel(cube());
        const page = model.pages[0];
        const at = model.layout.pages[0].parts[0];
        const pieces = model.pattern.islands[0].pieces.map((p) => shape(p.loops[0].map((q) => toPage(q, at))));
        for (const t of page.texts.filter((x) => x.kind === 'edge-id')) {
            const p = new Vector2(t.at[0], t.at[1]);
            expect(pieces.some((s) => pointIn(s, p))).toBe(true);
        }
    });

    it('the PDF has one page per page, a valid cross-reference table and page sizes in points', () => {
        const model = paperModel(cube(), undefined, { scale: 1 / 2, flaps: false });
        const pdf = pagesPDF(model.pages);
        expect(pdf.startsWith('%PDF-1.4')).toBe(true);
        expect(pdf.match(/\/Type \/Page /g)).toHaveLength(model.pages.length);
        expect(pdf).toContain('/MediaBox [0 0 595.276 841.89]');
        const xref = Number(/startxref\n(\d+)/.exec(pdf)![1]);
        expect(pdf.slice(xref, xref + 4)).toBe('xref');
        const offsets = [...pdf.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
        offsets.forEach((o, i) => expect(pdf.slice(o, o + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
        // Single-byte throughout, so it can be written as Latin-1.
        for (let i = 0; i < pdf.length; i++) expect(pdf.charCodeAt(i)).toBeLessThan(256);
    });
});

describe('PaperCraft — print-then-cut and fold threshold (ADR-112 P3, D7)', () => {
    it('registration marks sit in the corners of each page, and parts keep clear of them', () => {
        const model = paperModel(cube(), undefined, { registrationMarks: true });
        const page = model.pages[0];
        const marks = page.lines.filter((l) => l.layer === 'registration');
        expect(marks).toHaveLength(5);
        // The solid square, top-left of the printable area.
        expect(marks[0].points[0]).toEqual([10, 297 - 10 - 5]);
        // Parts start 10 mm further in than the margin.
        for (const at of model.layout.pages[0].parts) {
            for (const p of partOutline(model, at.part)) {
                const [x, y] = toPage(p, at);
                expect(x).toBeGreaterThanOrEqual(20 - 1e-6);
                expect(y).toBeLessThanOrEqual(297 - 20 + 1e-6);
            }
        }
        expect(pageSVG(page)).toContain('data-layer="registration" fill="#000"');
        expect(pagesPDF(model.pages)).toContain(' h f');
    });

    it('folds shallower than the threshold are not drawn', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, [...Array(12)].map((_, i) => new Vector3(Math.cos((i * Math.PI) / 6), Math.sin((i * Math.PI) / 6), 0)), 1);
        const all = paperModel(mesh, undefined, { flaps: false });
        const shallow = paperModel(mesh, undefined, { flaps: false, foldThresholdDeg: 45 });
        const folds = (m: typeof all) => m.pages.flatMap((p) => p.lines).filter((l) => l.degrees !== undefined && !l.flap);
        // A 12-sided band folds 30° between sides, 90° onto its caps.
        expect(folds(all).some((l) => Math.abs(Math.abs(l.degrees!) - 30) < 1e-6)).toBe(true);
        expect(folds(shallow).every((l) => Math.abs(l.degrees!) >= 45)).toBe(true);
        expect(folds(shallow).length).toBeGreaterThan(0);
    });
});

function partOutline(model: ReturnType<typeof paperModel>, part: number): [number, number][] {
    return [
        ...model.pattern.islands[part].pieces.flatMap((p) => p.loops[0].map((q) => [q[0], q[1]] as [number, number])),
        ...model.flaps.flaps.filter((f) => f.side.island === part).flatMap((f) => f.outline.map((q) => [q[0], q[1]] as [number, number])),
    ];
}

function expectPartsOnPaper(page: PageDrawing, model: ReturnType<typeof paperModel>): void {
    const layoutPage = model.layout.pages[page.index];
    for (const at of layoutPage.parts) {
        for (const p of partOutline(model, at.part)) {
            const [x, y] = toPage(p, at);
            expect(x).toBeGreaterThanOrEqual(10 - 1e-6);
            expect(y).toBeGreaterThanOrEqual(10 - 1e-6);
            expect(x).toBeLessThanOrEqual(page.width - 10 + 1e-6);
            expect(y).toBeLessThanOrEqual(page.height - 10 + 1e-6);
        }
    }
}

function pointIn(piece: FlatPiece, p: Vector2): boolean {
    let inside = false;
    const ring = piece.loops[0];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i], b = ring[j];
        if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
}
