/**
 * FlatPattern — every face that lies flat or unrolls flat gets a pattern,
 * and several faces share one sheet.
 *
 * The regressions this locks: a planar face (triangle / n-gon) had no
 * pattern at all, and a FLAT quad — `ruled` under ADR-003 — went through
 * the conical rail unfold, which bent its straight rails into arcs about
 * an estimated apex. Each fixture runs in the XY plane and in a rotated,
 * tilted, off-origin frame (axis-aligned fixtures hide projection bugs).
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector2, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { isDevelopable } from './Developability';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { flatPieceOfFace, layoutFlatSheet, unwrapNet, type FlatIsland, type FlatPiece } from './FlatPattern';
import { foldStyle } from './FlatSheetSVG';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { kernelQuery } from '../half-edge/KernelQuery';
import { reverseFreeSheet } from '../half-edge/MeshReverse';

const FRAMES: [string, Matrix4][] = [
    ['XY plane', new Matrix4()],
    [
        'rotated, tilted, off-origin',
        new Matrix4()
            .makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.9)
            .setPosition(137.5, -42.25, 18),
    ],
];

/** A closed straight-edged polygon; returns its face. */
function polygon(mesh: HalfEdgeMesh, pts: Vector3[]): Face {
    const vs = pts.map((p) => mesh.addVertex(p));
    for (let i = 0; i < vs.length; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % vs.length]);
    const face = [...mesh.faces.values()].at(-1);
    if (!face) throw new Error('polygon did not close a face');
    return face;
}

function piece(mesh: HalfEdgeMesh, face: Face): FlatPiece {
    const p = flatPieceOfFace(mesh, face);
    if (typeof p === 'string') throw new Error(`no pattern: ${p}`);
    return p;
}

/** Side lengths of a 2D ring, in order. */
function sides(ring: Vector2[]): number[] {
    return ring.map((p, i) => p.distanceTo(ring[(i + 1) % ring.length]));
}

function signedArea(ring: Vector2[]): number {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
}

describe.each(FRAMES)('FlatPattern — %s', (_name, M) => {
    const at = (x: number, y: number) => new Vector3(x, y, 0).applyMatrix4(M);

    it('a triangle (planar) lays flat with its side lengths and area intact', () => {
        const mesh = new HalfEdgeMesh();
        const face = polygon(mesh, [at(0, 0), at(6, 1), at(2, 5)]);
        expect(face.surface.kind).toBe('planar');
        const p = piece(mesh, face);
        expect(p.kind).toBe('planar');
        expect(p.loops).toHaveLength(1);
        const got = sides(p.loops[0]);
        const want = [Math.hypot(6, 1), Math.hypot(4, 4), Math.hypot(2, 5)];
        got.forEach((s, i) => expect(s).toBeCloseTo(want[i], 9));
        expect(signedArea(p.loops[0])).toBeCloseTo(0.5 * Math.abs(6 * 5 - 1 * 2), 9);
    });

    it('a flat irregular quad (ruled, ADR-003) lays flat as its own outline, not a conical fan', () => {
        const mesh = new HalfEdgeMesh();
        const pts: [number, number][] = [[0, 0], [7, 0], [5, 3], [1, 4]];
        const face = polygon(mesh, pts.map(([x, y]) => at(x, y)));
        expect(face.surface.kind).not.toBe('planar');
        const p = piece(mesh, face);
        expect(p.kind).toBe('planar');
        expect(p.rulings).toHaveLength(0);
        // Exactly the four corners, with the true sides and area.
        expect(p.loops[0]).toHaveLength(4);
        const want = pts.map(([x, y], i) => {
            const [x2, y2] = pts[(i + 1) % 4];
            return Math.hypot(x2 - x, y2 - y);
        });
        const got = sides(p.loops[0]);
        // The walk may start at any corner; compare as a cyclic sequence.
        const k = got.findIndex((s) => Math.abs(s - want[0]) < 1e-9);
        expect(k).toBeGreaterThanOrEqual(0);
        want.forEach((s, i) => expect(got[(k + i) % 4]).toBeCloseTo(s, 9));
        // Longest side lies along +x (square to the sheet), CCW.
        expect(Math.abs(signedArea(p.loops[0]))).toBeCloseTo(19, 9);
        expect(signedArea(p.loops[0])).toBeGreaterThan(0);
    });

    it('a face with a hole keeps the hole', () => {
        const mesh = new HalfEdgeMesh();
        const host = polygon(mesh, [at(0, 0), at(10, 0), at(10, 8), at(0, 8)]);
        const inner = [at(3, 3), at(6, 3), at(6, 5), at(3, 5)].map((p) => mesh.addVertex(p));
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, inner[i], inner[(i + 1) % 4]);
        expect(host.innerLoops.length).toBe(1);
        const p = piece(mesh, host);
        expect(p.loops).toHaveLength(2);
        expect(Math.abs(signedArea(p.loops[0]))).toBeCloseTo(80, 9);
        expect(Math.abs(signedArea(p.loops[1]))).toBeCloseTo(6, 9);
    });

    it('a disc (arc boundary) lays flat as a circle', () => {
        const mesh = new HalfEdgeMesh();
        const center = at(0, 0);
        const normal = new Vector3(0, 0, 1).transformDirection(M);
        const refAxis = new Vector3(1, 0, 0).transformDirection(M);
        const v1 = mesh.addVertex(at(-2, 0));
        const v2 = mesh.addVertex(at(2, 0));
        const top: ArcCurve = { type: 'arc', center: center, normal, radius: 2, startAngle: Math.PI, sweepAngle: -Math.PI, refAxis };
        const bottom: ArcCurve = { type: 'arc', center: center, normal, radius: 2, startAngle: 0, sweepAngle: -Math.PI, refAxis };
        mesh.makeArcEdge(v1, v2, top, false, true);
        mesh.makeArcEdge(v2, v1, bottom, false, true);
        const disc = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === 2);
        expect(disc).toBeDefined();
        const p = piece(mesh, disc!);
        expect(p.kind).toBe('planar');
        const c = p.loops[0].reduce((s, q) => s.add(q), new Vector2()).divideScalar(p.loops[0].length);
        for (const q of p.loops[0]) expect(q.distanceTo(c)).toBeCloseTo(2, 2);
        expect(Math.abs(signedArea(p.loops[0]))).toBeCloseTo(Math.PI * 4, 1);
    });

    it('a curved developable band still unrolls through its rails', () => {
        const mesh = new HalfEdgeMesh();
        const normal = new Vector3(0, 0, 1).transformDirection(M);
        const refAxis = new Vector3(1, 0, 0).transformDirection(M);
        const v1 = mesh.addVertex(at(-1, 0));
        const v2 = mesh.addVertex(at(1, 0));
        mesh.makeFaceEdge(v1, v2);
        const arc: ArcCurve = { type: 'arc', center: at(0, 0), normal, radius: 1, startAngle: Math.PI, sweepAngle: -Math.PI, refAxis };
        mesh.makeArcEdge(v1, v2, arc, false, true);
        const digon = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === 2)!;
        mesh.extrudeFace(digon, 2);
        const band = [...mesh.faces.values()].find((f) => f.surface.kind !== 'planar' && isDevelopable(f) && mesh.getFaceEdges(f).some((h) => h.curve.type === 'arc'))!;
        const p = piece(mesh, band);
        expect(p.kind).toBe('unrolled');
        expect(p.railALength).toBeCloseTo(Math.PI, 1);
        expect(p.rulings.length).toBeGreaterThan(0);
    });
});

describe('FlatPattern — sheet', () => {
    it('writes a face id from an untrusted document as text, not markup', () => {
        const mesh = new HalfEdgeMesh();
        const face = polygon(mesh, [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 1, 0), new Vector3(0, 1, 0)]);
        const evil = '"><script>alert(1)</script><g a="';
        const svg = layoutFlatSheet([{ pieces: [{ ...piece(mesh, face), faceId: evil }], folds: [] }]).svg;
        expect(svg).not.toContain('<script>');
        expect(svg).toContain('data-face="&quot;&gt;&lt;script&gt;');
    });

    it('prints at full size: the SVG is its viewBox in millimeters (ADR-112 D6)', () => {
        const mesh = new HalfEdgeMesh();
        // A 0.21 m × 0.297 m sheet face, the size of an A4 page.
        const face = polygon(mesh, [new Vector3(0, 0, 0), new Vector3(0.21, 0, 0), new Vector3(0.21, 0.297, 0), new Vector3(0, 0.297, 0)]);
        const sheet = layoutFlatSheet([{ pieces: [piece(mesh, face)], folds: [] }]);
        const svg = sheet.svg.match(/<svg [^>]*>/)![0];
        const [, , vbW, vbH] = svg.match(/viewBox="([^"]+)"/)![1].split(' ').map(Number);
        const width = Number(svg.match(/width="([\d.]+)mm"/)![1]);
        const height = Number(svg.match(/height="([\d.]+)mm"/)![1]);
        expect(width).toBeCloseTo(vbW * 1000, 1);
        expect(height).toBeCloseTo(vbH * 1000, 1);
        // The face itself, inside the margin, is 210 × 297 mm in some orientation.
        const sides = [sheet.width, sheet.height].map((m) => m * 1000).sort((a, b) => a - b);
        expect(sides[0]).toBeCloseTo(210, 3);
        expect(sides[1]).toBeCloseTo(297, 3);
    });

    it('lays several islands out without overlap, one outline each', () => {
        const mesh = new HalfEdgeMesh();
        const faces = [
            polygon(mesh, [new Vector3(0, 0, 0), new Vector3(4, 0, 0), new Vector3(4, 3, 0), new Vector3(0, 3, 0)]),
            polygon(mesh, [new Vector3(10, 0, 0), new Vector3(16, 1, 0), new Vector3(12, 5, 0)]),
            polygon(mesh, [new Vector3(0, 10, 0), new Vector3(9, 10, 0), new Vector3(9, 12, 0), new Vector3(0, 12, 0)]),
        ];
        const sheet = layoutFlatSheet(faces.map((f) => ({ pieces: [piece(mesh, f)], folds: [] })));
        expect(sheet.islands).toHaveLength(3);
        expect((sheet.svg.match(/<path /g) ?? []).length).toBe(3);
        // Ink follows the theme: no hard-coded color on the drawing.
        expect(sheet.svg).toContain('stroke="currentColor"');
        expect(sheet.svg).not.toMatch(/stroke="#/);
        const boxes = sheet.islands.map(({ pieces: [p] }) => {
            const xs = p.loops[0].map((q) => q.x), ys = p.loops[0].map((q) => q.y);
            return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
        });
        for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
                const a = boxes[i], b = boxes[j];
                const overlap = a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
                expect(overlap).toBe(false);
            }
            expect(boxes[i].x0).toBeGreaterThanOrEqual(-1e-9);
            expect(boxes[i].y0).toBeGreaterThanOrEqual(-1e-9);
            expect(boxes[i].x1).toBeLessThanOrEqual(sheet.width + 1e-9);
            expect(boxes[i].y1).toBeLessThanOrEqual(sheet.height + 1e-9);
        }
    });
});

// ─────────────────────────────────────────────────────────────────────
// Net
// ─────────────────────────────────────────────────────────────────────

/** Even-odd containment over a piece's loops — independent of the module's. */
function inside(p: FlatPiece, x: number, y: number): boolean {
    let c = false;
    for (const ring of p.loops) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const a = ring[i], b = ring[j];
            if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
        }
    }
    return c;
}

/**
 * Raster the island on an offset grid: the number of sample points
 * covered by two or more faces. A clean net has none.
 */
function overlapCells(island: FlatIsland, n = 160): number {
    const pts = island.pieces.flatMap((p) => p.loops[0]);
    const x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
    const y0 = Math.min(...pts.map((p) => p.y)), y1 = Math.max(...pts.map((p) => p.y));
    let bad = 0;
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            const x = x0 + ((i + 0.5 + 0.0137) / n) * (x1 - x0);
            const y = y0 + ((j + 0.5 + 0.0291) / n) * (y1 - y0);
            if (island.pieces.filter((p) => inside(p, x, y)).length > 1) bad++;
        }
    }
    return bad;
}

function areaOf(p: FlatPiece): number {
    return p.loops.reduce((s, ring, i) => s + (i === 0 ? 1 : -1) * Math.abs(signedArea(ring)), 0);
}

/** A prism: `pts` extruded by `h`. Returns every face. */
function prism(mesh: HalfEdgeMesh, pts: Vector3[], h: number): Face[] {
    return addPolygonPrismShell(mesh, pts, h);
}

describe.each(FRAMES)('FlatPattern — net, %s', (_name, M) => {
    const at = (x: number, y: number) => new Vector3(x, y, 0).applyMatrix4(M);

    it('unwraps a box into one connected net: 6 faces, 5 folds, no overlap, true areas', () => {
        const mesh = new HalfEdgeMesh();
        const faces = prism(mesh, [at(0, 0), at(3, 0), at(3, 2), at(0, 2)], 1.5);
        expect(faces).toHaveLength(6);
        const net = unwrapNet(mesh, faces);
        expect(net.islands).toHaveLength(1);
        const [island] = net.islands;
        expect(island.pieces).toHaveLength(6);
        expect(island.folds).toHaveLength(5);
        expect(overlapCells(island)).toBe(0);
        const total = island.pieces.reduce((s, p) => s + areaOf(p), 0);
        expect(total).toBeCloseTo(2 * (3 * 2 + 3 * 1.5 + 2 * 1.5), 6);
        // Each fold is a real shared edge: its two ends are corners of two pieces.
        for (const [a, b] of island.folds) {
            const touching = island.pieces.filter((p) =>
                [...p.anchors.values()].some((q) => q.distanceTo(a) < 1e-6) &&
                [...p.anchors.values()].some((q) => q.distanceTo(b) < 1e-6));
            expect(touching.length).toBeGreaterThanOrEqual(2);
        }
    });

    it('cuts a hinge rather than overlap: the reflex corner of an L-prism', () => {
        // Around the L's inner corner the faces' angles sum past 360°,
        // so a net keeping every hinge there would fold over itself.
        const mesh = new HalfEdgeMesh();
        const faces = prism(mesh, [at(0, 0), at(4, 0), at(4, 1), at(1, 1), at(1, 4), at(0, 4)], 1);
        expect(faces).toHaveLength(8);
        const net = unwrapNet(mesh, faces);
        const pieces = net.islands.flatMap((i) => i.pieces);
        expect(pieces).toHaveLength(8);
        for (const island of net.islands) expect(overlapCells(island)).toBe(0);
        // Still a net, not eight loose pieces.
        expect(net.islands.length).toBeLessThan(8);
        expect(net.islands.reduce((s, i) => s + i.folds.length, 0)).toBe(8 - net.islands.length);
    });

    it('keeps faces that do not touch as separate islands', () => {
        const mesh = new HalfEdgeMesh();
        const a = polygon(mesh, [at(0, 0), at(2, 0), at(2, 2), at(0, 2)]);
        const b = polygon(mesh, [at(5, 0), at(7, 0), at(6, 2)]);
        const net = unwrapNet(mesh, [a, b]);
        expect(net.islands).toHaveLength(2);
        expect(net.islands.every((i) => i.folds.length === 0)).toBe(true);
    });

    it('hinges a curved band to its flat neighbor along a ruling', () => {
        const mesh = new HalfEdgeMesh();
        const normal = new Vector3(0, 0, 1).transformDirection(M);
        const refAxis = new Vector3(1, 0, 0).transformDirection(M);
        const v1 = mesh.addVertex(at(-1, 0));
        const v2 = mesh.addVertex(at(1, 0));
        mesh.makeFaceEdge(v1, v2);
        const arc: ArcCurve = { type: 'arc', center: at(0, 0), normal, radius: 1, startAngle: Math.PI, sweepAngle: -Math.PI, refAxis };
        mesh.makeArcEdge(v1, v2, arc, false, true);
        const digon = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === 2)!;
        mesh.extrudeFace(digon, 2);
        const faces = [...mesh.faces.values()];
        const band = faces.find((f) => f.surface.kind !== 'planar' && isDevelopable(f) && mesh.getFaceEdges(f).some((h) => h.curve.type === 'arc'))!;
        const net = unwrapNet(mesh, faces);
        const bandIsland = net.islands.find((i) => i.pieces.some((p) => p.faceId === band.id))!;
        expect(bandIsland.pieces.length).toBeGreaterThan(1);
        const bandPiece = bandIsland.pieces.find((p) => p.faceId === band.id)!;
        expect(bandPiece.kind).toBe('unrolled');
        // The fold it hangs on is a ruling: the extrusion height long.
        const onBand = bandIsland.folds.filter(([a, b]) =>
            [...bandPiece.anchors.values()].some((q) => q.distanceTo(a) < 1e-6) &&
            [...bandPiece.anchors.values()].some((q) => q.distanceTo(b) < 1e-6));
        expect(onBand.length).toBeGreaterThanOrEqual(1);
        for (const [a, b] of onBand) expect(a.distanceTo(b)).toBeCloseTo(2, 6);
        for (const island of net.islands) expect(overlapCells(island)).toBe(0);
    });

    it('draws a box\'s folds as mountains of 90°, labeled, and leaves them out of the cut outline', () => {
        const mesh = new HalfEdgeMesh();
        const faces = prism(mesh, [at(0, 0), at(3, 0), at(3, 2), at(0, 2)], 1.5);
        const net = unwrapNet(mesh, faces);
        expect(net.islands).toHaveLength(1);
        expect(net.islands[0].foldDegrees).toHaveLength(5);
        for (const d of net.islands[0].foldDegrees!) expect(d).toBeCloseTo(90, 9);
        const sheet = layoutFlatSheet(net.islands);
        expect(sheet.islands[0].foldDegrees).toEqual(net.islands[0].foldDegrees);
        expect((sheet.svg.match(/data-fold="mountain"/g) ?? []).length).toBe(5);
        expect(sheet.svg).not.toMatch(/data-fold="valley"/);
        expect((sheet.svg.match(/<title>Mountain fold, 90°<\/title>/g) ?? []).length).toBe(5);
        expect((sheet.svg.match(/<text data-fold-label=""[^>]*>90°<\/text>/g) ?? []).length).toBe(5);
    });

    it('draws a fold that rises towards the faces\' front as a valley, one that falls away as a mountain, each with its angle', () => {
        const kinds = new Set<string>();
        for (const turnOver of [false, true]) {
            const mesh = new HalfEdgeMesh();
            // Two squares on x = 0, the right one tilted 45° out of the plane.
            const v = [[-1, -1, 0], [0, -1, 0], [Math.SQRT1_2, -1, Math.SQRT1_2], [Math.SQRT1_2, 1, Math.SQRT1_2], [0, 1, 0], [-1, 1, 0]]
                .map(([x, y, z]) => mesh.addVertex(new Vector3(x, y, z).applyMatrix4(M)));
            // Drawn as a person draws it: the outline, then the crease across it.
            for (let i = 0; i < 6; i++) mesh.makeFaceEdge(v[i], v[(i + 1) % 6]);
            mesh.makeFaceEdge(v[1], v[4]);
            expect(mesh.faces.size).toBe(2);
            // The same sheet turned over reads every fold the other way.
            if (turnOver) expect(reverseFreeSheet(mesh, [...mesh.faces.values()][0])).toBe(true);
            // Which way the sheet faces decides the reading: towards its front
            // the tilted square rises (a valley) or falls away (a mountain).
            const left = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).includes(v[0]))!;
            const front = new Vector3(...kernelQuery(mesh)!.face(left.id)!.normal!);
            const rises = new Vector3().subVectors(v[2].position, v[1].position).dot(front) > 0;
            const net = unwrapNet(mesh, [...mesh.faces.values()]);
            expect(net.islands).toHaveLength(1);
            expect(net.islands[0].foldDegrees).toHaveLength(1);
            expect(net.islands[0].foldDegrees![0]).toBeCloseTo(rises ? -45 : 45, 9);
            const svg = layoutFlatSheet(net.islands).svg;
            const kind = rises ? 'valley' : 'mountain';
            expect(svg).toMatch(new RegExp(`data-fold="${kind}" data-fold-degrees="${rises ? '-' : ''}45\\.0000" [^>]*stroke-dasharray="${rises ? '6,4' : '8,3,1.5,3'}"`));
            expect(svg).toContain(`<title>${rises ? 'Valley' : 'Mountain'} fold, 45°</title>`);
            kinds.add(kind);
        }
        expect([...kinds].sort()).toEqual(['mountain', 'valley']);
    });

    it('styles a fold by its sign, and one of no known sign or flat apart from both', () => {
        expect(foldStyle(30).kind).toBe('mountain');
        expect(foldStyle(-30).kind).toBe('valley');
        expect(foldStyle(30).attrs).not.toBe(foldStyle(-30).attrs);
        expect(foldStyle(0)).toMatchObject({ kind: 'flat', label: null });
        expect(foldStyle(null)).toMatchObject({ kind: '', label: null });
        expect(foldStyle(undefined).attrs).not.toBe(foldStyle(-30).attrs);
        expect(foldStyle(179.96).label).toBe('180°');
        expect(foldStyle(-22.5).label).toBe('22.5°');
    });
});

describe('FlatPattern — net options', () => {
    it('connect: false gives one island per face', () => {
        const mesh = new HalfEdgeMesh();
        const faces = prism(mesh, [new Vector3(0, 0, 0), new Vector3(3, 0, 0), new Vector3(3, 2, 0), new Vector3(0, 2, 0)], 1.5);
        const net = unwrapNet(mesh, faces, false);
        expect(net.islands).toHaveLength(6);
    });
});
