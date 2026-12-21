/**
 * The paper fit: a triangle mesh to one sheet of paper pieces, each within
 * a gap of the mesh, joined by glued seams (ADR-308). Charts are grown on
 * planes, cylinders and cones (`paperParts`), held to the gap at every
 * point of their triangles, not only at the corners, welded into one
 * kernel mesh document (`paperWeld`), read, and checked: a piece the
 * kernel's validator finds fault with is drawn as its triangles and the
 * sheet is welded again. Unless the caller keeps every piece, a piece
 * narrower than the gap (no point of it more than half the gap from its
 * own edge) is left off the sheet, and its neighbors' sides beside it are
 * open edges. The sheet is then measured against the mesh (`paperReport`).
 * @internal
 */
import { loadMesh } from '@commonplace-technologies/kernel/step-support';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import type { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { mergeSmall, sharpRegions, topology, vtx, type TriMesh } from './paperMesh';
import { narrowerThan } from './paperNarrow';
import { paperPieces, type PaperPiece } from './paperParts';
import type { Developable } from './paperSurface';
import { holdToGap, MEASURE_SHARE } from './paperMeasure';
import { leftOffReport, measureSheet, type LeftOffPiece, type PieceDistances, type SheetDistances } from './paperReport';
import { weld } from './paperWeld';
import type { V3 } from '../stlMath';
import { say, sentences } from '@commonplace-technologies/kernel/step-support';

/** @internal */
export interface PaperFitSettings {
    gap: number;
    sharpAngle: number;
    kinds: readonly Developable['kind'][];
    seamCost?: Float64Array;
    /** Which pieces are left off the sheet: those narrower than the gap (the default), or none. */
    leaveOff?: 'narrow' | 'nothing';
}

/**
 * One piece of the sheet as the fit reports it.
 * @internal
 */
export interface PaperFitPieceReport {
    surface: Developable;
    triangles: number[];
    /** The larger of `distances`' two. */
    largestDistance: number;
    distances: PieceDistances;
    /** Why the piece is drawn as its triangles, flat; absent when it is one face (or strips of one surface). */
    asTriangles?: string;
}

/**
 * `leftOff`, when a piece was narrower than the gap and left off the
 * sheet: the input triangles in the pieces left off (a triangle a seam
 * split with a kept piece included), those pieces' share of the mesh's
 * area, each piece with its outline, and whether leaving them off split
 * the sheet.
 * @internal
 */
export type PaperFitRun =
    | { ok: true; mesh: HalfEdgeMesh; pieces: PaperFitPieceReport[]; faces: number; largestDistance: number; distances: SheetDistances; leftOff?: { triangles: number[]; area: number; pieces: LeftOffPiece[]; splitsSheet: boolean } }
    | { ok: false; code: 'invalid-mesh' | 'failed'; message: string };

/** How many times the sheet is welded again after the validator finds fault with a piece. */
const VALIDATE_ROUNDS = 8;
/** How many points past the gap a piece's refit takes in, one a round, before it is drawn as its triangles. */
const REFIT_ROUNDS = 12;
/** The refit decides a piece is within the gap to this fraction of the measure's margin. */
const REFIT_SHARE = 8;

/**
 * The shares of the gap the pieces are fitted to, tried in turn until the
 * sheet as drawn measures within the whole gap: where pieces meet, a corner
 * moves into its neighbors' surfaces and an outline is drawn through fewer
 * corners, so a sheet fitted to the whole gap can stand a little past it.
 */
const FIT_SHARES = [0.9, 0.8, 0.7];

/**
 * Fit at each share of the gap in turn (`FIT_SHARES`) and keep the first
 * sheet whose measured `largestDistance` is within the gap; if none is,
 * the nearest one tried (fitting stops once a smaller share stands no
 * nearer), whose distances say by how much.
 * @internal
 */
export function runPaperFit(input: TriMesh, settings: PaperFitSettings): PaperFitRun {
    let best: PaperFitRun | null = null;
    for (const share of FIT_SHARES) {
        const run = runAt(input, { ...settings, gap: settings.gap * share });
        if (!run.ok) return best ?? run;
        if (run.largestDistance <= settings.gap) return run;
        // A smaller share that stands no nearer will not help the next one either.
        if (best?.ok && run.largestDistance >= best.largestDistance) break;
        best = run;
    }
    return best!;
}

function runAt(input: TriMesh, settings: PaperFitSettings): PaperFitRun {
    // A piece the kernel will not take as one face, whose borders were moved onto its surfaces' crossings,
    // is fitted again with its borders where the charts put them (cut straight): those pieces fit as before.
    let plain = new Set<number>();
    for (let attempt = 0; ; attempt++) {
        const r = runPieces(input, settings, plain);
        if (!('retry' in r) ) return r;
        if (attempt >= PLAIN_ROUNDS) return runPieces(input, settings, null) as PaperFitRun;
        plain = new Set([...plain, ...r.retry]);
    }
}

/** How many times the fit is run again with more charts' borders left plain. */
const PLAIN_ROUNDS = 3;

/**
 * One fit; `plain`, the charts whose borders stay off their surfaces' crossings (all of them when null). It
 * asks to be run again, naming the charts to add to `plain`, when a piece with a moved border cannot be one face.
 */
function runPieces(input: TriMesh, settings: PaperFitSettings, plain: ReadonlySet<number> | null): PaperFitRun | { retry: number[] } {
    const top0 = topology(input);
    if (top0.nT === 0) return { ok: false, code: 'invalid-mesh', message: sentences(say('paper-fit.no-triangles')) };
    if (top0.nonManifold.length) return { ok: false, code: 'invalid-mesh', message: sentences(say('paper-fit.non-manifold', { edges: top0.nonManifold.length })) };
    let total = 0;
    for (let t = 0; t < top0.nT; t++) total += top0.area[t];
    if (!(total > 0)) return { ok: false, code: 'invalid-mesh', message: sentences(say('paper-fit.no-area')) };
    const sharp = mergeSmall(top0, sharpRegions(top0, settings.sharpAngle), SLIVER_SHARE);
    const all = paperPieces(top0, sharp, { gap: settings.gap, kinds: settings.kinds, seamCost: settings.seamCost, plain: plain ?? undefined, crossing: plain !== null });
    const retryFor = (faulted: Iterable<number>): number[] => (plain ? [...new Set([...faulted].map((i) => pieces[i].chart).filter((c) => all.crossed.has(c) && !plain.has(c)))] : []);
    const { top, parent } = all;
    // A piece narrower than the gap is left off: the sheet has an open edge where it was.
    const narrow = settings.leaveOff === 'nothing' ? [] : all.pieces.filter((p) => narrowerThan(p.flat, settings.gap)), pieces = all.pieces.filter((p) => !narrow.includes(p));
    if (!pieces.length) return { ok: false, code: 'failed', message: sentences(say('paper-fit.too-narrow')) };
    let whole = 0, off = 0;
    for (let t = 0; t < top.nT; t++) whole += top.area[t];
    for (const p of narrow) for (const t of p.tris) off += top.area[t];
    const leftOffTriangles = [...new Set(narrow.flatMap((p) => p.tris.map((t) => parent[t])))].sort((a, b) => a - b);
    const facets = new Map<number, string>();
    // The charts hold a piece to the gap at its corners (they fit on a sample of them); between corners a
    // triangle can stand farther off (a flat side of a prism inside the cylinder through its edges). Each piece
    // is measured over its triangles; one past the gap is refit by the minimax fit on its corners and the points
    // found past it, one more a round (Remez's first algorithm); one still past it is drawn as its triangles.
    const margin = settings.gap * MEASURE_SHARE;
    pieces.forEach((p, i) => {
        const cells: number[] = [];
        for (const t of p.tris) for (let k = 0; k < 3; k++) cells.push(...vtx(top.mesh, top.mesh.tri[3 * t + k]));
        const corners = [...new Set(p.tris.flatMap((t) => [0, 1, 2].map((k) => top.mesh.tri[3 * t + k])))].map((v) => vtx(top.mesh, v));
        const held = holdToGap(p.surface, cells, corners, settings.gap, margin / REFIT_SHARE, REFIT_ROUNDS);
        if (held.fits) p.surface = held.surface;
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
        const again = retryFor([...w.facets.keys()].filter((i) => !facets.has(i)));
        if (again.length) return { retry: again };
        const read = loadMesh(w.doc);
        if (!read.ok) return { ok: false, code: 'failed', message: sentences(say('paper-fit.no-load', { why: read.error.message })) };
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
            if (problems.length) return { ok: false, code: 'failed', message: sentences(say('paper-fit.no-validate', { problem: problems[0] })) };
            for (const [i, why] of w.facets) facets.set(i, why);
            const measured = report(top, parent, pieces, facets, read.mesh, w.partOf, margin);
            // A piece left off opens a hole only where the sheet has an open edge beside it, within the glued seams' gap.
            const leftOff = narrow.length
                ? { leftOff: { triangles: leftOffTriangles, area: whole > 0 ? off / whole : 0, ...leftOffReport(top, parent, pieces, narrow, measured.openEdgeDistance, 2 * settings.gap) } }
                : {};
            return { ok: true, mesh: read.mesh, faces: w.faces, ...leftOff, pieces: measured.pieces, largestDistance: measured.largestDistance, distances: measured.distances };
        }
        const badAgain = retryFor(bad);
        if (badAgain.length) return { retry: badAgain };
        for (const [i, why] of w.facets) facets.set(i, why);
        for (const i of bad) facets.set(i, 'the kernel would not accept it as one face');
    }
}

/** Each piece's distances from the mesh, measured at every point of the sheet and of the mesh. */
function report(top: ReturnType<typeof topology>, parent: Int32Array, pieces: PaperPiece[], facets: ReadonlyMap<number, string>, mesh: HalfEdgeMesh, partOf: ReadonlyMap<string, number>, margin: number): { pieces: PaperFitPieceReport[]; largestDistance: number; distances: SheetDistances; openEdgeDistance: (p: V3) => number } {
    const measured = measureSheet(top, pieces, mesh, partOf, new Set(facets.keys()), margin);
    const out = pieces.map((p, i): PaperFitPieceReport => {
        const d = measured.pieces[i];
        return {
            surface: p.surface, triangles: [...new Set(p.tris.map((t) => parent[t]))].sort((a, b) => a - b),
            largestDistance: Math.max(d.fromMesh, d.fromSheet), distances: d,
            ...(facets.has(i) ? { asTriangles: facets.get(i)! } : {}),
        };
    });
    return { pieces: out, largestDistance: Math.max(measured.sheet.fromMesh, measured.sheet.fromSheet), distances: measured.sheet, openEdgeDistance: measured.openEdgeDistance };
}

/** A sharp region under this share of the mesh's area joins its neighbor: a fine fillet is not a piece of its own. */
const SLIVER_SHARE = 0.004;
