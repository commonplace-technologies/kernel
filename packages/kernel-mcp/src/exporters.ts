/**
 * Files an agent can hand to someone: STEP (exact surfaces, for CAD and
 * fabrication), STL and OBJ (triangles, for printing and viewers), and a
 * paper pattern (every face laid flat with numbered seams, as PDF or SVG).
 */
import {
    paperModel,
    paperPageSvg,
    paperPdf,
    query,
    transformEntities,
} from '@commonplace-technologies/kernel';
import { writeStep } from '@commonplace-technologies/kernel-step';
import { writeStl } from '@commonplace-technologies/kernel-stl';
import { writeObj } from '@commonplace-technologies/kernel-obj';
import { METERS_PER_UNIT, type NamedModel, type Units } from './scene';

/** STEP: the models as one part, in the scene's units, faces exact where the kernel holds them exactly. */
export function exportStep(models: readonly NamedModel[], units: Units, name: string): { text: string; ledger: ReturnType<typeof writeStep>['ledger'] } {
    const s = METERS_PER_UNIT[units];
    // writeStep reads each model in meters: scale the scene's numbers to meters, and write the file in its units.
    const matrix = [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
    const result = writeStep(models.map((m) => ({ model: m.model, matrix })), { name, units });
    return { text: result.text, ledger: result.ledger };
}

/**
 * Binary STL, in the scene's units: the kernel's print tessellation
 * (`writeStl`), every face over one shared sampling of its edges, so curved
 * faces meet without cracks.
 */
export function exportStl(models: readonly NamedModel[], units: Units): Uint8Array {
    const s = METERS_PER_UNIT[units];
    // writeStl reads each model in meters: scale the scene's numbers to meters, and write the file in its units.
    const matrix = [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
    return writeStl(models.map((m) => ({ model: m.model, matrix })), { units, name: 'Commonplace kernel STL' }).bytes;
}

/**
 * Wavefront OBJ, in the scene's units: one object per model and one group
 * per face, over the same print tessellation as STL (`writeObj`), with
 * smooth normals on curved faces and face colors as materials.
 */
export function exportObj(models: readonly NamedModel[], units: Units, materialsFile: string): { text: string; materials?: string } {
    const s = METERS_PER_UNIT[units];
    // writeObj reads each model in meters: scale the scene's numbers to meters, and write the file in its units.
    const matrix = [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
    const result = writeObj(models.map((m) => ({ model: m.model, matrix })), { units, names: models.map((m) => m.name), name: 'Commonplace kernel OBJ', materialsFile });
    return { text: result.text, materials: result.materials };
}

/** Twice the signed area of a closed polygon, halved. */
function shoelace(loop: readonly (readonly [number, number])[]): number {
    let twice = 0;
    for (let i = 0; i < loop.length; i++) {
        const [ax, ay] = loop[i];
        const [bx, by] = loop[(i + 1) % loop.length];
        twice += ax * by - bx * ay;
    }
    return twice / 2;
}

export type PaperSize = 'A0' | 'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'A6' | 'Letter' | 'Legal' | 'Tabloid';

export interface PaperExport {
    pdf?: string;
    svgPages?: string[];
    pages: number;
    /** Separate pieces of paper (islands of faces joined at folds). */
    parts: number;
    /** Each piece laid flat, in scene units: the faces in it, its extent on the sheet and its area. */
    pieces: { faces: number; width: number; height: number; area: number; exact: boolean }[];
    /** Faces that could not be laid flat, with the kernel's reason. */
    refused: { faceId: string; code: string; message: string }[];
    /** Model-to-paper ratio (1 is full size, 0.02 is 1:50). */
    ratio: number;
}

/**
 * A paper pattern of one model: each face laid flat, seams numbered, flaps
 * on the seams, on pages at a standard scale. PDF: one file; SVG: one per page.
 * `ratio` is model-to-paper (0.02 is 1:50); omitted, the largest
 * standard scale at which every part fits a page.
 */
export async function exportPaper(
    model: NamedModel,
    units: Units,
    options: { faceIds?: readonly string[]; format: 'pdf' | 'svg'; paper: PaperSize; ratio?: number },
): Promise<PaperExport> {
    // The pattern reads lengths as meters. In other units, lay out a copy
    // scaled to meters, so the fitted scale is a standard one at real size.
    const perUnit = METERS_PER_UNIT[units];
    let sheet = model.model;
    if (perUnit !== 1) {
        sheet = sheet.clone();
        const ids = query(sheet).faceIds();
        const scaled = await transformEntities(sheet, {
            entityIds: [...ids],
            matrix: { elements: [perUnit, 0, 0, 0, 0, perUnit, 0, 0, 0, 0, perUnit, 0, 0, 0, 0, 1] },
        });
        if (!scaled.ok) throw new Error(`Could not scale "${model.name}" to meters for the pattern: ${scaled.error?.message ?? scaled.error?.code ?? 'refused'}.`);
    }
    const paper = paperModel(sheet, options.faceIds && options.faceIds.length > 0 ? [...options.faceIds] : undefined, {
        paper: { size: options.paper },
        scale: options.ratio ?? 'fit',
    });
    const refused = paper.pattern.refused.map((r) => {
        const x = r as unknown as { faceId?: string; code?: string; message?: string };
        return { faceId: String(x.faceId ?? ''), code: String(x.code ?? ''), message: String(x.message ?? '') };
    });
    const pieces = paper.pattern.islands.map((island) => {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, area = 0;
        for (const piece of island.pieces) {
            for (const [x, y] of piece.loops[0] ?? []) {
                minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
            }
            piece.loops.forEach((loop, i) => { area += (i === 0 ? 1 : -1) * Math.abs(shoelace(loop)); });
        }
        const r = (x: number) => Math.round(x * 1e4) / 1e4;
        return {
            faces: new Set(island.pieces.map((p) => p.faceId.split('#')[0])).size,
            width: r((maxX - minX) / perUnit), height: r((maxY - minY) / perUnit), area: r(area / (perUnit * perUnit)),
            exact: island.pieces.every((p) => p.exact),
        };
    });
    const common = { pages: paper.pages.length, parts: paper.pattern.islands.length, pieces, refused, ratio: paper.scale };
    if (options.format === 'pdf') return { ...common, pdf: paperPdf(paper, model.name) };
    return { ...common, svgPages: paper.pages.map((p) => paperPageSvg(p)) };
}
