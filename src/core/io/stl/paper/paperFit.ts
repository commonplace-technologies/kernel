/**
 * The paper fit: a triangle mesh to one sheet of paper pieces, each within
 * a gap of the mesh, joined by glued seams (ADR-308). Charts are grown on
 * planes, cylinders and cones (`paperParts`), welded into one kernel mesh
 * document (`paperWeld`), read, and checked: a piece the kernel's
 * validator finds fault with is drawn as its triangles and the sheet is
 * welded again. A piece narrower than the gap (no point of it more than
 * half the gap from its own edge) is left off the sheet: it stands for less
 * than the fit already lets the sheet miss by, and its neighbors' sides
 * beside it are open edges.
 * @internal
 */
import { loadMesh } from '../../../half-edge/MeshDocument';
import { validateMesh } from '../../../half-edge/MeshValidator';
import type { HalfEdgeMesh } from '../../../half-edge/HalfEdgeMesh';
import { mergeSmall, sharpRegions, topology, vtx, type MeshTopology, type TriMesh } from './paperMesh';
import { narrowerThan } from './paperNarrow';
import { paperPieceSteps, type PaperPiece } from './paperParts';
import { chartFitter, runChartSteps, type ChartAnswer, type ChartJob } from './paperCharts';
import { distanceTo, tighten, type Developable } from './paperSurface';
import { weld } from './paperWeld';
import { dist, type V3 } from '../stlMath';

/** @internal */
export interface PaperFitSettings {
    gap: number;
    sharpAngle: number;
    kinds: readonly Developable['kind'][];
    seamCost?: Float64Array;
}

/**
 * One piece of the sheet as the fit reports it.
 * @internal
 */
export interface PaperFitPieceReport {
    surface: Developable;
    triangles: number[];
    largestDistance: number;
    /** Why the piece is drawn as its triangles, flat; absent when it is one face (or strips of one surface). */
    asTriangles?: string;
}

/**
 * `leftOff`, when a piece was narrower than the gap and left off the
 * sheet: the input triangles in the pieces left off (a triangle a seam
 * split with a kept piece included), and those pieces' share of the
 * mesh's area.
 * @internal
 */
export type PaperFitRun =
    | { ok: true; mesh: HalfEdgeMesh; pieces: PaperFitPieceReport[]; faces: number; largestDistance: number; leftOff?: { triangles: number[]; area: number } }
    | { ok: false; message: string };

/** How many times the sheet is welded again after the validator finds fault with a piece. */
const VALIDATE_ROUNDS = 8;

/** @internal */
export function runPaperFit(input: TriMesh, settings: PaperFitSettings): PaperFitRun {
    const top0 = topology(input);
    return runChartSteps(paperFitSteps(top0, settings), chartFitter(top0, { gap: settings.gap, kinds: settings.kinds }));
}

/**
 * {@link runPaperFit} on `topology(input)` as steps: the chart fits it
 * needs are yielded (see `chartSteps`, `speculate` included), the rest
 * runs in place.
 * @internal
 */
export function* paperFitSteps(top0: MeshTopology, settings: PaperFitSettings & { speculate?: number }): Generator<ChartJob[], PaperFitRun, ChartAnswer[]> {
    if (top0.nT === 0) return { ok: false, message: 'The mesh has no triangles.' };
    if (top0.nonManifold.length) return { ok: false, message: `The mesh has ${top0.nonManifold.length} edges shared by more than two triangles.` };
    let total = 0;
    for (let t = 0; t < top0.nT; t++) total += top0.area[t];
    if (!(total > 0)) return { ok: false, message: 'The mesh has no area.' };
    const sharp = mergeSmall(top0, sharpRegions(top0, settings.sharpAngle), SLIVER_SHARE);
    const all = yield* paperPieceSteps(top0, sharp, { gap: settings.gap, kinds: settings.kinds, seamCost: settings.seamCost, speculate: settings.speculate });
    const { top, parent } = all;
    // A piece narrower than the gap is left off: the sheet has an open edge where it was.
    const narrow = all.pieces.filter((p) => narrowerThan(p.flat, settings.gap)), pieces = all.pieces.filter((p) => !narrow.includes(p));
    if (!pieces.length) return { ok: false, message: 'Every piece is narrower than the gap.' };
    let whole = 0, off = 0;
    for (let t = 0; t < top.nT; t++) whole += top.area[t];
    for (const p of narrow) for (const t of p.tris) off += top.area[t];
    const leftOff = narrow.length
        ? { leftOff: { triangles: [...new Set(narrow.flatMap((p) => p.tris.map((t) => parent[t])))].sort((a, b) => a - b), area: whole > 0 ? off / whole : 0 } }
        : {};
    const facets = new Map<number, string>();
    // A piece the charts let past the gap at a corner (they fit on a sample) is refit on every
    // corner by the minimax fit; one still past it is drawn as its triangles.
    pieces.forEach((p, i) => {
        const corners = [...new Set(p.tris.flatMap((t) => [0, 1, 2].map((k) => top.mesh.tri[3 * t + k])))].map((v) => vtx(top.mesh, v));
        if (corners.every((q) => distanceTo(p.surface, q) <= settings.gap)) return;
        const f = tighten(p.surface, corners);
        if (f.gap <= settings.gap) p.surface = f.surface;
        else facets.set(i, 'no plane, cylinder or cone holds it within the gap');
    });
    const at = new Map<number, number[]>(); // vertex → pieces
    pieces.forEach((p, i) => { for (const t of p.tris) for (let k = 0; k < 3; k++) { const v = top.mesh.tri[3 * t + k], l = at.get(v); if (!l) at.set(v, [i]); else if (!l.includes(i)) l.push(i); } });
    const neighbors = (i: number): Set<number> => {
        const out = new Set<number>();
        for (const t of pieces[i].tris) for (let k = 0; k < 3; k++) for (const j of at.get(top.mesh.tri[3 * t + k])!) if (j !== i) out.add(j);
        return out;
    };
    for (let round = 0; ; round++) {
        const w = weld(top, pieces, { gap: 2 * settings.gap, scale: 1, thin: settings.gap / 4 }, facets);
        const read = loadMesh(w.doc);
        if (!read.ok) return { ok: false, message: `The sheet did not load: ${read.error.message}` };
        const problems = validateMesh(read.mesh);
        // The pieces whose faces the validator names, by the face and half-edge ids the weld wrote.
        const bad = new Set<number>();
        for (const p of problems) for (const m of p.matchAll(/\b[fhb]h?(\d+)(?:_\d+)?\b/g)) {
            const part = w.partOf.get(`f${m[1]}`);
            if (part === undefined) continue;
            // A piece drawn as triangles is at fault only where its neighbors moved its corners: they go flat too.
            if (!w.facets.has(part)) bad.add(part);
            else for (const n of neighbors(part)) if (!w.facets.has(n)) bad.add(n);
        }
        if (problems.length === 0 || bad.size === 0 || round >= VALIDATE_ROUNDS) {
            if (problems.length) return { ok: false, message: `The sheet does not validate: ${problems[0]}` };
            for (const [i, why] of w.facets) facets.set(i, why);
            return { ok: true, mesh: read.mesh, faces: w.faces, ...leftOff, ...report(top, parent, pieces, facets, w.positions) };
        }
        for (const [i, why] of w.facets) facets.set(i, why);
        for (const i of bad) facets.set(i, 'the kernel would not accept it as one face');
    }
}

/** Each piece's largest distance from the mesh, measured on the sheet. */
function report(top: ReturnType<typeof topology>, parent: Int32Array, pieces: PaperPiece[], facets: ReadonlyMap<number, string>, moved: ReadonlyMap<number, V3>): { pieces: PaperFitPieceReport[]; largestDistance: number } {
    const m = top.mesh;
    let largest = 0;
    const out = pieces.map((p, i): PaperFitPieceReport => {
        let d = 0;
        for (const t of p.tris) for (let k = 0; k < 3; k++) {
            const v = m.tri[3 * t + k], q = vtx(m, v);
            // A face stands off the mesh by its surface's distance, and where its outline's corners moved; a piece
            // drawn as triangles only where its corners moved toward a neighbor's surface.
            d = Math.max(d, dist(q, moved.get(v) ?? q), facets.has(i) ? 0 : distanceTo(p.surface, q));
        }
        largest = Math.max(largest, d);
        return { surface: p.surface, triangles: [...new Set(p.tris.map((t) => parent[t]))].sort((a, b) => a - b), largestDistance: d, ...(facets.has(i) ? { asTriangles: facets.get(i)! } : {}) };
    });
    return { pieces: out, largestDistance: largest };
}

/** A sharp region under this share of the mesh's area joins its neighbor: a fine fillet is not a piece of its own. */
const SLIVER_SHARE = 0.004;
