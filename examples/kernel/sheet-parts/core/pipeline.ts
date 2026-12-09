/**
 * From a triangle mesh to packed, cuttable parts: regions, outlines,
 * spanning patches, flat parts with folds, cut paths with flaps, sheets.
 * Lengths are millimeters throughout (the mesh is scaled on the way in).
 */
import { cutPath, centroid, type CutPath } from './joins';
import { packSheets, type Sheets } from './layout';
import { bounds, topology, type MeshTopology, type TriMesh } from './mesh';
import { buildOutlines, type Outlines, type RegionOutline } from './outline';
import { spanPolygon, MAX_POINTS, type Patch } from './patch';
import { mergeSmall, refineRegions, sharpRegions, splitRegion, type Regions } from './regions';
import { selfCrossings, signedArea, unfoldPatch, type Fold } from './unfold';
import type { SheetPart } from './export';
import { len, pointTriangleDistance, type V2, type V3 } from './vec';

export interface Params {
    /** Millimeters per model unit. */
    unit: number;
    /** Edges sharper than this split regions, degrees. */
    sharpDeg: number;
    /** Split regions until there are this many (0 = sharp edges only). */
    targetParts: number;
    /** 0 = stiff (fewest bends), 1 = flexible (closest fit). */
    flex: number;
    /** Outline thinning tolerance as a fraction of the model's size. */
    detail: number;
    /** Most points per part outline. */
    maxPoints: number;
    /** Glue flap depth, mm; 0 for none. */
    flapDepth: number;
    /** Bends smaller than this are not drawn, degrees. */
    minFoldDeg: number;
    sheetW: number;
    sheetH: number;
    margin: number;
    gap: number;
    /** Split regions with a handle and parts that overlap themselves until they don't. */
    autoSplit: boolean;
}

export const DEFAULTS: Params = {
    unit: 1, sharpDeg: 30, targetParts: 0, flex: 0.5, detail: 0.004, maxPoints: 60,
    flapDepth: 8, minFoldDeg: 1, sheetW: 610, sheetH: 457, margin: 10, gap: 6, autoSplit: true,
};

export interface PartResult {
    region: number;
    outline: RegionOutline;
    patch?: Patch;
    flat?: V2[];
    folds: Fold[];
    /** Outline sides that cross each other when flat. */
    crossings: number;
    /** Farthest model vertex of the region from the part, mm. */
    deviation: number;
    problem?: string;
    /** Whether splitting the region in two may fix the problem. */
    splittable?: boolean;
    cut?: CutPath;
    /** Flat size, mm. */
    size: V2;
}

export interface Result {
    top: MeshTopology;
    regions: Regions;
    outlines: Outlines;
    parts: PartResult[];
    sheets: Sheets;
    /** Parts as laid on the sheets (indexed like `sheets.placed[].part`, which indexes `drawn`). */
    drawn: SheetPart[];
    /** Which entry of `parts` each drawn part is. */
    drawnPart: number[];
    diagonal: number;
    timeMs: number;
}

export function scaleMesh(mesh: TriMesh, s: number): TriMesh {
    return { pos: mesh.pos.map((x) => x * s), tri: mesh.tri };
}

export function run(input: TriMesh, p: Params): Result {
    const t0 = performance.now();
    const mesh = p.unit === 1 ? input : scaleMesh(input, p.unit);
    const top = topology(mesh);
    const diag = len(bounds(mesh).size);
    const sharp = mergeSmall(top, sharpRegions(top, p.sharpDeg), 0.004);
    let regions = p.targetParts > sharp.count ? refineRegions(top, sharp, p.targetParts) : sharp;
    const lengthScale = diag / 10;
    const weights = { fit: 1, bend: (0.02 + 2 * (1 - p.flex) * (1 - p.flex)) * lengthScale };
    let outlines: Outlines = buildOutlines(top, regions, p.detail * diag, Math.min(p.maxPoints, MAX_POINTS));
    let parts = makeParts();
    // A region with a handle, or a part that overlaps itself flat, is split in two and the whole is redone.
    for (let round = 0; round < 12 && p.autoSplit; round++) {
        const bad = parts.filter((q) => q.splittable).map((q) => q.region);
        if (bad.length === 0) break;
        let next = regions;
        for (const r of bad) next = splitRegion(top, next, r);
        if (next.count === regions.count) break;
        regions = next;
        outlines = buildOutlines(top, regions, p.detail * diag, Math.min(p.maxPoints, MAX_POINTS));
        parts = makeParts();
    }
    function makeParts(): PartResult[] { return outlines.regions.map((outline) => {
        const base: PartResult = { region: outline.region, outline, folds: [], crossings: 0, deviation: 0, size: [0, 0] };
        if (outline.problem) return { ...base, problem: outline.problem, splittable: /handle/.test(outline.problem) };
        const pts = outline.points.map((q) => q.p), nrm = outline.points.map((q) => q.n);
        let patch: Patch;
        try { patch = spanPolygon(pts, nrm, weights); } catch (e) { return { ...base, problem: (e as Error).message }; }
        const { flat, folds } = unfoldPatch(pts, patch);
        // Lay every part outside-up: a clockwise flat outline is mirrored.
        if (signedArea(flat) < 0) for (const q of flat) q[0] = -q[0];
        const crossings = selfCrossings(flat);
        let deviation = 0;
        const seen = new Set<number>();
        for (const t of outline.tris) for (let k = 0; k < 3; k++) {
            const v = mesh.tri[3 * t + k];
            if (seen.has(v)) continue;
            seen.add(v);
            const q: V3 = [mesh.pos[3 * v], mesh.pos[3 * v + 1], mesh.pos[3 * v + 2]];
            let d = Infinity;
            for (const [i, j, l] of patch.triangles) d = Math.min(d, pointTriangleDistance(q, pts[i], pts[j], pts[l]));
            deviation = Math.max(deviation, d);
        }
        const seamOfSide = outline.points.map((q) => q.seam);
        const cut = cutPath(flat, seamOfSide, outlines.seams, outline.region, { flapDepth: p.flapDepth });
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const q of cut.cut) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
        const problem = crossings > 0 ? 'This part overlaps itself when flat. Split it into more parts.' : undefined;
        return { ...base, patch, flat, folds, crossings, deviation, cut, size: [x1 - x0, y1 - y0], problem, splittable: crossings > 0 };
    }); }
    const drawnPart: number[] = [];
    const drawn: SheetPart[] = [];
    parts.forEach((part, i) => {
        if (!part.flat || !part.cut) return;
        const minFold = (p.minFoldDeg * Math.PI) / 180;
        const lines = (sign: number): [V2, V2][] => part.folds.filter((f) => f.angle * sign > minFold).map((f) => [part.flat![f.a], part.flat![f.b]]);
        const small = Math.min(part.size[0], part.size[1]);
        drawn.push({
            cut: part.cut.cut, score: part.cut.score, valley: lines(1), mountain: lines(-1),
            label: String(i + 1), labelAt: centroid(part.flat), labelHeight: Math.max(3, Math.min(14, small * 0.12)),
        });
        drawnPart.push(i);
    });
    const sheets = packSheets(drawn.map((d) => d.cut), p.sheetW, p.sheetH, p.margin, p.gap);
    return { top, regions, outlines, parts, sheets, drawn, drawnPart, diagonal: diag, timeMs: performance.now() - t0 };
}
