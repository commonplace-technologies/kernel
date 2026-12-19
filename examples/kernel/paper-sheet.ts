/**
 * The kernel without the app: make a curved sheet that bends from flat
 * stock, give it a thickness, cut a window through it, and lay every face
 * of the panel flat for cutting.
 *
 *   npx tsx examples/kernel/paper-sheet.ts
 *
 * It imports one package by name, `@commonplace-technologies/kernel`, as a
 * program outside this repository would.
 *
 * Every modeling step goes through the same verbs the host's tools
 * call on commit, with the postcondition gate on: a step either commits a
 * mesh the validator accepts, or returns a typed refusal and leaves the
 * model as it was. The unfold asks for exact pieces only, so a face that
 * would have to stretch to lie flat is refused, not approximated.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    HalfEdgeMesh,
    computeMassProperties,
    develop,
    draw,
    kernelQuery,
    loadKernel,
    meshVerbContext,
    offset,
    subtract,
    unfold,
    validate,
    type VerbResult,
} from '@commonplace-technologies/kernel';

/** What a run did, for a caller that wants more than the printed lines. */
export interface RunSummary {
    developed: boolean;
    /** Area of the sheet, integrated on its own surface. */
    sheetArea: number;
    /** Area of the sheet's flat piece, measured on the page. */
    flatArea: number;
    /** Largest edge-length strain on the sheet's piece: 0 when it lies flat exactly. */
    sheetStrain: number;
    thickened: boolean;
    /** Whether the window cut committed, and on which Boolean engine. */
    windowCut: boolean;
    engine: 'exact' | 'bsp' | undefined;
    /** Faces of the thickened panel, and how many of them laid flat exactly. */
    panelFaces: number;
    exactPieces: number;
    refused: number;
    /** Validator problems on the final mesh. */
    problems: number;
}

/** Area of a closed polygon on the page (shoelace). */
function polygonArea(loop: readonly (readonly [number, number])[]): number {
    let twice = 0;
    for (let i = 0; i < loop.length; i++) {
        const [ax, ay] = loop[i];
        const [bx, by] = loop[(i + 1) % loop.length];
        twice += ax * by - bx * ay;
    }
    return Math.abs(twice) / 2;
}

function report<T>(step: string, r: VerbResult<T>): boolean {
    console.log(r.ok ? `${step}: committed` : `${step}: refused [${r.error?.code}] ${r.error?.message}`);
    return r.ok;
}

export async function run(): Promise<RunSummary> {
    // Every verb checks the model after its step and rolls back a step that
    // would leave it invalid (refused with `postcondition-refused`).
    await loadKernel();

    // 1. A sheet swept from a curved rail along a straight direction. Every
    //    line of the sweep is straight and parallel, so the sheet bends from
    //    flat stock without stretching: a paper surface.
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const made = await develop(ctx, {
        kind: 'rail',
        rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]],
        family: { kind: 'cylindrical', offset: [0, 0, 2] },
    });
    const developed = report('develop a sheet from a rail', made);
    const sheetId = made.ok ? made.value?.faceId : undefined;
    const sheetArea = computeMassProperties(mesh).area;

    // 2. Lay the sheet flat. Its piece is an isometry of the face: every
    //    length on the page is the length on the sheet.
    const flat = unfold(mesh, sheetId ? [sheetId] : [], { exactOnly: true });
    const piece = flat.islands[0]?.pieces[0];
    const flatArea = piece ? polygonArea(piece.loops[0]) - piece.loops.slice(1).reduce((s, l) => s + polygonArea(l), 0) : 0;
    console.log(`  sheet: area ${sheetArea.toPrecision(8)} on the surface, ${flatArea.toPrecision(8)} on the page, `
        + `${piece?.exact ? 'exact' : 'not exact'}, strain ${piece?.strain ?? 'n/a'}`);

    // 3. Give it a thickness. The far side is the exact offset of the sheet,
    //    itself a paper surface, and the walls between them are ruled.
    const thick = sheetId ? await offset(ctx, { mode: 'push', faceIds: [sheetId], distance: 0.05 }) : undefined;
    const thickened = thick ? report('push the sheet to a 0.05 panel', thick) : false;

    // 4. Cut a window through the curved panel. The cut faces stay on the
    //    sheet's own surfaces, so they still lie flat exactly.
    const cutter = new HalfEdgeMesh();
    await draw.cuboid(meshVerbContext(cutter), {
        base: { kind: 'rectangle', corners: [[1.2, -1, 0.6], [1.8, -1, 0.6], [1.8, 2, 0.6], [1.2, 2, 0.6]] },
        height: 0.8,
    });
    const cut = await subtract(ctx, { other: cutter });
    const windowCut = report('cut a window through the panel', cut);
    const engine = cut.ok ? cut.value?.engine : undefined;
    if (engine) console.log(`  on the ${engine} Boolean engine`);

    // 5. Unfold every face of the panel, exact pieces only.
    const panel = unfold(mesh, undefined, { exactOnly: true, connect: false });
    const pieces = panel.islands.flatMap((i) => i.pieces);
    // A face split into gores comes back as several pieces, `<face id>#gore…`.
    const exactPieces = new Set(pieces.filter((p) => p.exact).map((p) => p.faceId.split('#gore')[0])).size;
    console.log(`  panel: ${kernelQuery(mesh).counts().faceCount} faces, ${exactPieces} laid flat exactly, ${panel.refused.length} refused`
        + (panel.refused.length > 0 ? ` (first: ${panel.refused[0].code})` : ''));

    const { problems } = validate(mesh, { expectClosed: thickened });
    console.log(`  validator: ${problems.length === 0 ? 'clean' : `${problems.length} problems: ${problems[0].message}`}`);

    return {
        developed, sheetArea, flatArea, sheetStrain: piece?.strain ?? Number.NaN,
        thickened, windowCut, engine, panelFaces: kernelQuery(mesh).counts().faceCount, exactPieces, refused: panel.refused.length, problems: problems.length,
    };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    run().catch((e: unknown) => { console.error(e); process.exit(1); });
}
