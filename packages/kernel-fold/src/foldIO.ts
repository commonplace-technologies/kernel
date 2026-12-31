/**
 * ADR-123 phase 4 — reading and writing a `.fold` with no host: the text
 * of a file built into a kernel mesh, and a mesh's sheet written as FOLD
 * text. The FOLD package (`packages/kernel-fold/src`, `foldApi.ts`) calls these; a
 * host places what is built itself.
 * @internal
 */

import type { IGeometryKernel } from '@commonplace-technologies/kernel/step-support';
import { kernelQuery } from '@commonplace-technologies/kernel/step-support';
import { storedFoldSteps } from '@commonplace-technologies/kernel/step-support';
import type { FoldSheet } from '@commonplace-technologies/kernel/step-support';
import { FOLD_REFUSALS, largestPanel } from '@commonplace-technologies/kernel/step-support';
import { checkFoldSheet } from '@commonplace-technologies/kernel/step-support';
import { settleFoldSteps } from './settleFoldSteps';
import { curvedSheetPattern, foldedCreaseAmong } from '@commonplace-technologies/kernel/step-support';
import { buildDefinitions } from '@commonplace-technologies/kernel/step-support';
import { buildLedger } from '@commonplace-technologies/kernel/step-support';
import type { ImportIR } from '@commonplace-technologies/kernel/step-support';
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import { runOracle } from '@commonplace-technologies/kernel/step-support';
import { FoldReadError, readFoldFile, sheetToFold, type FoldDocument, type FoldFrame, type FoldUnits } from './FoldFile';
import type { KernelQuery } from '@commonplace-technologies/kernel/step-support';
import type { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { METERS_PER_UNIT, type Vec3 } from '@commonplace-technologies/kernel/step-support';
import { FOLD_FILE_PLACE_REL } from '@commonplace-technologies/kernel/step-support';
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import { say, sentences } from '@commonplace-technologies/kernel/step-support';
import { refusedTerm } from '@commonplace-technologies/kernel/step-support';
import { maxOf, minOf, pushAll } from '@commonplace-technologies/kernel/step-support';

/**
 * Faces that may fail a per-face check (bent, crossed) before the file is
 * refused, as for a `.3dm`.
 * @internal
 */
const FOLD_MAX_BAD_FACE_FRACTION = 0.01;

/**
 * Read, check and build a FOLD file's text: the import IR, what was built
 * of it (one definition, its mesh in meters), and the ledger; or why
 * nothing was built.
 * @internal
 */
export function buildFold(text: string, label: string) {
    let ir: ImportIR;
    let points: Vec3[];
    let inside: (Vec3 | null)[];
    let stepFrames: number[];
    try {
        ({ ir, points, inside, stepFrames } = readFoldFile(text, label));
    } catch (err) {
        if (err instanceof FoldReadError) return { ok: false as const, code: 'unreadable' as const, why: err.message, ledger: [] as LedgerEntry[] };
        throw err;
    }
    const oracle = runOracle(ir, { maxBadFaceFraction: FOLD_MAX_BAD_FACE_FRACTION });
    if (!oracle.pass) {
        const checks = oracle.checks.filter((c) => c.status === 'fail').map((c) => `term.import-check-${c.id}`);
        return { ok: false as const, code: 'rejected' as const, why: sentences(say('rejected#checks', { checks })), ledger: [] as LedgerEntry[] };
    }
    const bad = oracle.badFaces;
    const kept: ImportIR = bad?.size
        ? { ...ir, definitions: ir.definitions.map((d) => ({ ...d, faces: d.faces.filter((_, k) => !bad.has(`${d.id}#${k}`)) })) }
        : ir;
    const built = buildDefinitions(kept, { allowOpen: true, keepSourceFaces: true });
    const ledger = buildLedger(kept, oracle, built);
    if (bad?.size) ledger.push({ stage: 'oracle', effect: 'lost', subject: 'faces', count: bad.size, reversible: 'from-source',
        detail: sentences(say('ledger.read.bad-faces')) });
    if (!built.some((b) => b.status === 'built')) {
        const refused = built[0];
        return { ok: false as const, code: 'rejected' as const, why: sentences(say('rejected#not-built', { why: refusedTerm(refused?.reason ?? 'empty') })), ledger };
    }
    const mesh = built.find((b) => b.status === 'built' && b.mesh)?.mesh;
    let frames = stepFrames;
    if (mesh) {
        const settled = settleFoldSteps(mesh);
        if (settled.moved) ledger.push({ stage: 'build', effect: 'changed', subject: 'fold steps', count: settled.moved, reversible: 'from-source',
            detail: sentences(say('ledger.read.fold-steps-moved', { degrees: settled.worst })) });
        if (settled.dropped.length) {
            ledger.push({ stage: 'build', effect: 'lost', subject: 'fold steps', count: settled.dropped.length, reversible: 'from-source',
                detail: sentences(say('ledger.read.fold-steps-dropped')) });
            frames = stepFrames.filter((_, k) => !settled.dropped.includes(k));
        }
    }
    const vertexIds = mesh ? vertexIdsAt(mesh, points, inside, METERS_PER_UNIT[ir.units.unit]) : points.map(() => null);
    return { ok: true as const, ir: kept, built, ledger, vertexIds, stepFrames: frames };
}

/**
 * The mesh vertex at each point (IR units, `scale` meters each), or null
 * where none lies within {@link FOLD_FILE_PLACE_REL} of the mesh's size: a
 * spatial hash of the vertices, each point looked up in its cell and the
 * cells beside it. Where several vertices lie at the point (the two
 * sides of a cut), the one with a face nearest `inside[i]`, a point inside
 * a face of the file's vertex `i`.
 */
function vertexIdsAt(mesh: HalfEdgeMesh, points: readonly Vec3[], inside: readonly (Vec3 | null)[], scale: number): (string | null)[] {
    const box = mesh.boundingBox();
    const size = box ? hypot3(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) : 0;
    const band = Math.max(FOLD_FILE_PLACE_REL * size, Number.MIN_VALUE);
    const cell = (x: number) => Math.floor(x / band);
    const grid = new Map<string, { id: string; x: number; y: number; z: number }[]>();
    for (const v of mesh.vertices.values()) {
        const { x, y, z } = v.position;
        const key = `${cell(x)},${cell(y)},${cell(z)}`;
        const list = grid.get(key) ?? [];
        list.push({ id: v.id, x, y, z });
        grid.set(key, list);
    }
    // The middle of each face round a vertex, for the vertices at one point.
    let faceMids: Map<string, Vec3[]> | null = null;
    const midsOf = (id: string): Vec3[] => {
        if (!faceMids) {
            faceMids = new Map();
            for (const f of mesh.faces.values()) {
                const vs = mesh.getFaceVertices(f);
                const mid: Vec3 = [0, 0, 0];
                for (const v of vs) { mid[0] += v.position.x / vs.length; mid[1] += v.position.y / vs.length; mid[2] += v.position.z / vs.length; }
                for (const v of vs) { const l = faceMids.get(v.id) ?? []; l.push(mid); faceMids.set(v.id, l); }
            }
        }
        return faceMids.get(id) ?? [];
    };
    return points.map(([px, py, pz], n) => {
        const [x, y, z] = [px * scale, py * scale, pz * scale];
        let found: { id: string; d: number }[] = [];
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
            for (const v of grid.get(`${cell(x) + i},${cell(y) + j},${cell(z) + k}`) ?? []) {
                const d = hypot3(v.x - x, v.y - y, v.z - z);
                if (d <= band) found.push({ id: v.id, d });
            }
        }
        if (!found.length) return null;
        const least = minOf(found.map((f) => f.d));
        found = found.filter((f) => f.d === least);
        const at = inside[n];
        if (found.length === 1 || !at) return found[0].id;
        const [ix, iy, iz] = [at[0] * scale, at[1] * scale, at[2] * scale];
        const far = (id: string) => minOf(midsOf(id).map((m) => hypot3(m[0] - ix, m[1] - iy, m[2] - iz)));
        return found.reduce((a, b) => (far(b.id) < far(a.id) ? b : a)).id;
    });
}

/**
 * The FOLD text for the faces of `geometry` in `selection` (all its faces
 * when none is selected), or the sentence saying why they are not a sheet.
 * Its stored fold steps go in as frames; when an edit
 * has lost them, the sheet is written as it is and `note` says so.
 * @internal
 */
export function foldTextFor(
    geometry: IGeometryKernel | null | undefined,
    selection: ReadonlySet<string>,
    options: { units?: FoldUnits | null; title?: string; creator?: string },
): { ok: true; text: string; note?: string; curved?: boolean } | { ok: false; message: string } {
    const q = geometry ? kernelQuery(geometry) : null;
    if (!q) return { ok: false, message: FOLD_REFUSALS.empty };
    const selected = [...selection].filter((id) => q.kindOf(id) === 'face');
    const faceIds = selected.length ? selected : q.faceIds();
    // Faces in more than one piece: each piece written as its own sheet,
    // the pieces side by side in one file.
    const pieces = facePieces(q, faceIds);
    if (pieces.length > 1) return piecesText(pieces.map((p) => foldTextFor(geometry, new Set(p), options)), options);
    const read = storedFoldSteps(q, faceIds);
    // ADR-123 D10 (slice C4): a sheet of two faces joined by a curved
    // crease is written with straight edges, and the note says how; a
    // folded one (C4b) is written laid flat from the state it keeps.
    if (!read.ok && geometry && (read.reason === 'curved-edge' || foldedCreaseAmong(geometry, faceIds))) {
        const pattern = curvedSheetPattern(geometry, faceIds);
        if (pattern.ok) {
            const r = foldTextFor(pattern.mesh, new Set(), options);
            return r.ok ? { ...r, note: curvedCreaseNote(pattern.pieces), curved: true } : r;
        }
    }
    if (!read.ok && read.reason !== 'steps-lost') return { ok: false, message: FOLD_REFUSALS[read.reason] };
    const { sheet } = read as { sheet: FoldSheet };
    // FOLD's edges are straight: a curved side has no
    // way into the file.
    if (sheet.panelCurvedEdges.some((e) => e.length > 0)) return { ok: false, message: foldCurvedSide() };
    // A crease pattern is the sheet laid flat: a sheet whose faces round a
    // corner do not add to 360° has none (it is not developable).
    const off = checkFoldSheet(sheet).filter((p) => p.check === 'developable');
    if (off.length) return { ok: false, message: notFlatMessage(off.length, maxOf(off.map((p) => Math.abs(p.by)))) };
    const steps = read.ok && read.steps.length ? read.steps : undefined;
    const doc = sheetToFold(sheet, {
        ground: largestPanel(q, sheet), units: options.units, title: options.title, creator: options.creator, ...(steps ? { steps } : {}),
    });
    // Laid flat, each face winds counter-clockwise. A sheet that closes on
    // itself (a band, a tube) unfolds with faces turned over: it has no
    // crease pattern without a cut.
    const xy = doc.vertices_coords ?? [];
    const over = (doc.faces_vertices ?? []).filter((f) => f.reduce((a, v, k) => {
        const p = xy[v], q = xy[f[(k + 1) % f.length]];
        return a + p[0] * q[1] - p[1] * q[0];
    }, 0) <= 0).length;
    if (over) return { ok: false, message: turnedOverMessage(over) };
    const text = `${JSON.stringify(doc, null, 1)}\n`;
    return read.ok ? { ok: true, text } : { ok: true, text, note: read.message };
}

/** The faces `faceIds` in their pieces: faces joined across an edge, breadth-first. */
function facePieces(q: KernelQuery, faceIds: readonly string[]): string[][] {
    const inSet = new Set(faceIds);
    const seen = new Set<string>();
    const pieces: string[][] = [];
    for (const start of faceIds) {
        if (seen.has(start)) continue;
        const piece = [start];
        seen.add(start);
        for (let i = 0; i < piece.length; i++) {
            for (const n of q.neighborsOfFace(piece[i]) ?? []) {
                if (inSet.has(n) && !seen.has(n)) { seen.add(n); piece.push(n); }
            }
        }
        pieces.push(piece);
    }
    return pieces;
}

/**
 * The pieces' FOLD texts as one file: each piece's crease pattern laid
 * beside the one before along x (a tenth of the widest piece apart), its
 * vertices, edges and faces numbered after theirs. Their fold sequences go
 * in as frames when every piece has as many; otherwise the pattern alone
 * is written, and the note says so. Refused when a piece is.
 */
function piecesText(
    written: ReturnType<typeof foldTextFor>[],
    options: { title?: string; creator?: string },
): ReturnType<typeof foldTextFor> {
    const refused = written.find((w) => !w.ok);
    if (refused) return refused;
    // The pieces in the order of their texts, not of the mesh's faces: a
    // file read back is written the same.
    written = [...written].sort((a, b) => {
        const [ta, tb] = [(a as { text: string }).text, (b as { text: string }).text];
        return ta < tb ? -1 : ta > tb ? 1 : 0;
    });
    const docs = written.map((w) => JSON.parse((w as { text: string }).text) as FoldDocument);
    const width = (d: FoldDocument) => Math.max(0, maxOf((d.vertices_coords ?? []).map((p) => p[0])));
    const gap = maxOf(docs.map(width)) / 10;
    const frameCounts = new Set(docs.map((d) => d.file_frames?.length ?? 0));
    const frames = frameCounts.size === 1 ? [...frameCounts][0] : 0;
    const out: FoldDocument = { ...docs[0], vertices_coords: [], edges_vertices: [], edges_assignment: [], edges_foldAngle: [], faces_vertices: [] };
    delete out.file_frames;
    if (options.title) out.file_title = options.title;
    const outFrames: FoldFrame[] = Array.from({ length: frames }, (_, k) => ({ ...docs[0].file_frames![k], vertices_coords: [], edges_foldAngle: [] }));
    let x = 0;
    for (const d of docs) {
        const v0 = out.vertices_coords!.length;
        pushAll(out.vertices_coords!, (d.vertices_coords ?? []).map(([px, py]) => [px + x, py]));
        pushAll(out.edges_vertices!, (d.edges_vertices ?? []).map(([a, b]) => [a + v0, b + v0] as [number, number]));
        pushAll(out.edges_assignment!, (d.edges_assignment ?? []));
        pushAll(out.edges_foldAngle!, (d.edges_foldAngle ?? []));
        pushAll(out.faces_vertices!, (d.faces_vertices ?? []).map((f) => f.map((v) => v + v0)));
        outFrames.forEach((f, k) => {
            const g = d.file_frames![k];
            pushAll(f.vertices_coords!, (g.vertices_coords ?? []).map(([px, py, pz]) => [px + x, py, pz ?? 0]));
            pushAll(f.edges_foldAngle!, (g.edges_foldAngle ?? []));
        });
        x += width(d) + gap;
    }
    if (frames) out.file_frames = outFrames;
    const notes = written.map((w) => (w as { note?: string }).note).filter((n): n is string => !!n);
    if (!frames && docs.some((d) => d.file_frames?.length)) notes.push('The pieces fold through different numbers of steps, so only their crease patterns are written.');
    const text = `${JSON.stringify(out, null, 1)}\n`;
    return notes.length ? { ok: true, text, note: [...new Set(notes)].join(' ') } : { ok: true, text };
}

/**
 * What the note says of a curved crease written in `pieces` straight pieces.
 * @internal
 */
function curvedCreaseNote(pieces: number): string {
    return sentences(say('writeFold/unwritable#curved-crease', { pieces }));
}

/**
 * Why a sheet that does not lie flat is not written: `corners` of its
 * corners have faces that add to other than 360°, by up to `degrees`.
 * @internal
 */
function notFlatMessage(corners: number, degrees: number): string {
    return sentences(say('writeFold/unwritable#not-flat', { corners, degrees }));
}

/**
 * Why a sheet that does not unfold flat is not written: laid flat,
 * `faces` of its faces come out turned over.
 * @internal
 */
function turnedOverMessage(faces: number): string {
    return sentences(say('writeFold/unwritable#turned-over', { faces }));
}

/**
 * Why a sheet with a curved side is not written.
 * @internal
 */
export function foldCurvedSide(): string {
    return sentences(say('writeFold/unwritable#curved-side'));
}
