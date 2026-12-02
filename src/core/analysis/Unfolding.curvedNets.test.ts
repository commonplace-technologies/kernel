/**
 * Nets across curved edges and the caller's seams ("net exactness"): closed
 * developable solids unfold to one island, curved edges whose runs are
 * congruent fold, curved seams that cannot fold are laid touching, and
 * no two pieces overlap.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { chainFixtures } from '../math/DevelopableChain.testutil';
import { MeshHistory } from '../commands/MeshHistory';
import { developableBrushStep } from '../verbs/developableBrushStep';
import { layoutFlatSheet, unwrapNet } from './FlatPattern';
import { unfoldFaces, type PatternEdge, type PatternIsland, type PatternPiece, type Point2 } from './Unfolding';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

/** The pattern's chord budget: 1 mm. */
const CHORD = 1e-3;

/**
 * At most how much shorter than a circle of radius `r` its chord polygon
 * drawn to the budget is, over a length `len`: a chord of sag `s` falls
 * short of its arc by `(4/3)(s/r)` of its length, to first order.
 */
const chordDeficit = (len: number, r: number) => (4 / 3) * (CHORD / r) * len;

/** A cylinder (`scale` 1) or cone frustum of radius 1 and height 2, capped. */
function capped(scale = 1): HalfEdgeMesh {
    return buildMonogonSolid({ radius: 1, height: 2, scale }).mesh;
}

/** `capped(scale)` with its top cap extruded again by `height`, tapered by `scale2`. */
function stacked(scale: number, scale2: number, height: number): HalfEdgeMesh {
    const mesh = capped(scale);
    const top = [...mesh.faces.values()]
        .filter((f) => f.surface.kind === 'planar')
        .sort((a, b) => b.outerLoop!.vertex.position.z - a.outerLoop!.vertex.position.z)[0];
    mesh.extrudeFace(top, height, undefined, scale2);
    return mesh;
}

const length = (path: readonly Point2[]) =>
    path.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - path[i][0], p[1] - path[i][1]), 0);

function inside(p: PatternPiece, x: number, y: number): boolean {
    let c = false;
    for (const ring of p.loops) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const a = ring[i], b = ring[j];
            if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
        }
    }
    return c;
}

/** Sample points covered by two or more pieces, on an offset grid. A clean net has none. */
function overlapCells(island: PatternIsland, n = 200): number {
    const pts = island.pieces.flatMap((p) => p.loops[0]);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    let bad = 0;
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            const x = x0 + ((i + 0.5137) / n) * (x1 - x0);
            const y = y0 + ((j + 0.5291) / n) * (y1 - y0);
            if (island.pieces.filter((p) => inside(p, x, y)).length > 1) bad++;
        }
    }
    return bad;
}

/** Every edge of the island with the record of its mate's half, when the mate is in the island. */
function mated(mesh: HalfEdgeMesh, island: PatternIsland): [PatternEdge, PatternEdge][] {
    const byHalf = new Map<string, PatternEdge>();
    for (const p of island.pieces) for (const e of p.edges) byHalf.set(e.halfEdgeId, e);
    const out: [PatternEdge, PatternEdge][] = [];
    for (const e of byHalf.values()) {
        const twin = mesh.halfEdges.get(e.halfEdgeId)?.twin;
        const other = twin ? byHalf.get(twin.id) : undefined;
        if (other && e.halfEdgeId < other.halfEdgeId) out.push([e, other]);
    }
    return out;
}

function roles(island: PatternIsland): Record<string, number> {
    const out: Record<string, number> = {};
    for (const e of island.pieces.flatMap((p) => p.edges)) out[e.role] = (out[e.role] ?? 0) + 1;
    return out;
}

describe('Unfolding — curved hinges and seams (P7)', () => {
    it('a capped cylinder is one island: the wall, its seam cut, and both caps touching its rails', () => {
        const mesh = capped();
        const pattern = unfoldFaces(mesh);
        expect(pattern.refused).toEqual([]);
        expect(pattern.islands).toHaveLength(1);
        const island = pattern.islands[0];
        expect(island.pieces).toHaveLength(3);
        for (const p of island.pieces) expect(p.exact).toBe(true);
        // Two rails and two caps, each side of each a touch; the seam twice, cut.
        expect(roles(island)).toEqual({ touch: 4, cut: 2 });
        const wall = island.pieces.find((p) => p.method === 'developed')!;
        for (const e of wall.edges.filter((x) => x.role === 'cut')) {
            // A closed band's seam has the band on both sides.
            expect(e.mateFaceIds).toEqual([wall.faceId]);
            expect(length(e.path)).toBeCloseTo(2, 12);
        }
        // Each rail is a straight run 2π long, exactly; its cap's circle the
        // same length within the chord budget.
        for (const [a, b] of mated(mesh, island).filter(([e]) => e.role === 'touch')) {
            const straight = a.path.length === 2 ? a : b;
            const circle = straight === a ? b : a;
            expect(straight.path).toHaveLength(2);
            expect(length(straight.path)).toBeCloseTo(2 * Math.PI, 12);
            expect(Math.abs(length(circle.path) - 2 * Math.PI)).toBeLessThan(chordDeficit(2 * Math.PI, 1));
        }
        expect(overlapCells(island)).toBe(0);
    });

    it('a capped cone frustum is one island: the big cap outside the sector, the small one inside its arc', () => {
        const mesh = capped(0.5);
        const pattern = unfoldFaces(mesh);
        expect(pattern.islands).toHaveLength(1);
        const island = pattern.islands[0];
        expect(island.pieces).toHaveLength(3);
        expect(roles(island)).toEqual({ touch: 4, cut: 2 });
        // The small cap (radius ½) is the tightest circle.
        for (const [a, b] of mated(mesh, island)) {
            const len = Math.max(length(a.path), length(b.path));
            expect(Math.abs(length(a.path) - length(b.path))).toBeLessThan(chordDeficit(len, 0.5));
        }
        expect(overlapCells(island)).toBe(0);
    });

    it('two bands of one cone fold along the circle between them: a curved fold, flat, its runs coincident', () => {
        // Radius 1 → 0.5 over 2, then 0.5 → 0.25 over 1: one cone.
        const mesh = stacked(0.5, 0.5, 1);
        const pattern = unfoldFaces(mesh);
        expect(pattern.islands).toHaveLength(1);
        const island = pattern.islands[0];
        expect(island.pieces).toHaveLength(4);
        expect(roles(island)).toEqual({ fold: 2, touch: 4, cut: 4 });
        const [fold, back] = mated(mesh, island).find(([e]) => e.role === 'fold')!;
        expect(fold.path.length).toBeGreaterThan(2);
        expect(fold.foldDegrees).toBeCloseTo(0, 6);
        expect(back.foldDegrees).toBeCloseTo(0, 6);
        // The same arc on the page from both bands, point for point.
        expect(Math.abs(length(fold.path) - length(back.path))).toBeLessThan(1e-9);
        const reversed = back.path.slice().reverse();
        expect(reversed).toHaveLength(fold.path.length);
        for (let i = 0; i < fold.path.length; i++) {
            expect(Math.hypot(fold.path[i][0] - reversed[i][0], fold.path[i][1] - reversed[i][1])).toBeLessThan(1e-9);
        }
        expect(overlapCells(island)).toBe(0);
    });

    it('a curved fold is drawn as a polyline on the sheet styled by its fold, not cut', () => {
        const mesh = stacked(0.5, 0.5, 1);
        const net = unwrapNet(mesh, [...mesh.faces.values()]);
        expect(net.islands[0].curvedFolds).toHaveLength(1);
        expect(net.islands[0].hinges?.map((h) => h.kind).sort()).toEqual(['fold', 'touch', 'touch']);
        const sheet = layoutFlatSheet(net.islands);
        expect(sheet.islands[0].curvedFolds).toHaveLength(1);
        expect(sheet.islands[0].hinges).toHaveLength(3);
        // The two bands continue one cylinder: the fold between them is flat.
        expect(net.islands[0].curvedFoldDegrees).toHaveLength(1);
        expect(Math.abs(net.islands[0].curvedFoldDegrees![0]!)).toBeLessThan(1e-6);
        expect(sheet.svg).toMatch(/<polyline [^>]*data-fold="flat"/);
    });

    it('two bands of one cylinder fold along their circle (a straight run on the page)', () => {
        const mesh = stacked(1, 1, 1);
        const pattern = unfoldFaces(mesh);
        expect(pattern.islands).toHaveLength(1);
        const island = pattern.islands[0];
        expect(roles(island)).toEqual({ fold: 2, touch: 4, cut: 4 });
        const [fold, back] = mated(mesh, island).find(([e]) => e.role === 'fold')!;
        expect(length(fold.path)).toBeCloseTo(2 * Math.PI, 12);
        expect(length(back.path)).toBeCloseTo(2 * Math.PI, 12);
        expect(overlapCells(island)).toBe(0);
    });

    it('a cylinder on a cone frustum cannot touch the frustum\'s inner arc: that seam is cut', () => {
        // The cylinder's rail is straight on the page; the frustum's top
        // circle is an arc the sector lies outside of, so a tangent line
        // there runs into the sector.
        const mesh = stacked(0.5, 1, 1);
        const pattern = unfoldFaces(mesh);
        expect(pattern.islands).toHaveLength(2);
        for (const island of pattern.islands) expect(overlapCells(island)).toBe(0);
    });

    it('the caller\'s seams are never hinged', () => {
        const mesh = stacked(1, 1, 1);
        const free = unfoldFaces(mesh);
        const [fold] = mated(mesh, free.islands[0]).find(([e]) => e.role === 'fold')!;
        const pattern = unfoldFaces(mesh, undefined, { seams: [fold.halfEdgeId] });
        expect(pattern.islands).toHaveLength(2);
        for (const island of pattern.islands) {
            const seam = island.pieces.flatMap((p) => p.edges).filter((e) => {
                const h = mesh.halfEdges.get(e.halfEdgeId)!;
                return e.halfEdgeId === fold.halfEdgeId || h.twin?.id === fold.halfEdgeId;
            });
            expect(seam).toHaveLength(1);
            expect(seam[0].role).toBe('cut');
        }
        // Either half names the edge.
        const twin = mesh.halfEdges.get(fold.halfEdgeId)!.twin!.id;
        expect(unfoldFaces(mesh, undefined, { seams: [twin] }).islands).toHaveLength(2);
    });

    it('a Developable Brush chain (cylinder then cone) is one island, folded flat along the ruling they share', () => {
        const mesh = new HalfEdgeMesh();
        const { railA, railB } = chainFixtures.cylinderThenCone();
        const r = developableBrushStep(new MeshHistory(), mesh, railA, railB);
        expect(r.kind).toBe('chain');
        const pattern = unfoldFaces(mesh);
        expect(pattern.refused).toEqual([]);
        expect(pattern.islands).toHaveLength(1);
        const island = pattern.islands[0];
        expect(island.pieces).toHaveLength(2);
        for (const p of island.pieces) expect(p.exact).toBe(true);
        const folds = island.pieces.flatMap((p) => p.edges).filter((e) => e.role === 'fold');
        expect(folds).toHaveLength(2);
        for (const f of folds) expect(f.foldDegrees ?? 0).toBeCloseTo(0, 6);
        for (const [a, b] of mated(mesh, island)) expect(Math.abs(length(a.path) - length(b.path))).toBeLessThan(1e-9);
        expect(overlapCells(island)).toBe(0);
    });
});
