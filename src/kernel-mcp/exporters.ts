/**
 * Files an agent can hand to someone: STEP (exact surfaces, for CAD and
 * fabrication), STL and OBJ (triangles, for printing and viewers), and a
 * paper pattern (every face laid flat with numbered seams, as PDF or SVG).
 */
import {
    kernelQuery,
    loadMesh,
    meshVerbContext,
    paperModel,
    paperPageSvg,
    paperPdf,
    saveMesh,
    transformEntities,
    type HalfEdgeMesh,
} from '@commonplace-technologies/kernel';
import { writeStep } from '@commonplace-technologies/kernel-step';
import { writeStl } from '@commonplace-technologies/kernel-stl';
import type { Model } from '@commonplace-technologies/kernel/step-support';
import { METERS_PER_UNIT, type Units } from './scene';

export interface ExportModel {
    name: string;
    model: Model;
    mesh: HalfEdgeMesh;
}

interface Triangles {
    name: string;
    positions: number[];
}

/** Every face's fill triangles, in double precision (the display frame is single precision). */
function triangles(model: ExportModel): Triangles {
    const q = kernelQuery(model.mesh)!;
    const positions: number[] = [];
    for (const id of q.faceIds()) {
        const p = q.faceTriangles(id);
        if (p) for (let i = 0; i < p.length; i++) positions.push(p[i]);
    }
    return { name: model.name, positions };
}

/** STEP: the models as one part, in the scene's units, faces exact where the kernel holds them exactly. */
export function exportStep(models: readonly ExportModel[], units: Units, name: string): { text: string; summary: unknown } {
    const s = METERS_PER_UNIT[units];
    // writeStep reads each model in meters: scale the scene's numbers to meters, and write the file in its units.
    const matrix = [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
    const result = writeStep(models.map((m) => ({ model: m.model, matrix })), { name, units });
    return { text: result.text, summary: result.summary };
}

/**
 * Binary STL, in the scene's units: the kernel's print tessellation
 * (`writeStl`), every face over one shared sampling of its edges, so curved
 * faces meet without cracks.
 */
export function exportStl(models: readonly ExportModel[], units: Units): Uint8Array {
    const s = METERS_PER_UNIT[units];
    // writeStl reads each model in meters: scale the scene's numbers to meters, and write the file in its units.
    const matrix = [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
    return writeStl(models.map((m) => ({ model: m.model, matrix })), { units, name: 'Commonplace kernel STL' }).bytes;
}

/** Wavefront OBJ: one object per model, its triangles welded by position. */
export function exportObj(models: readonly ExportModel[]): string {
    const lines = ['# Commonplace kernel OBJ'];
    let base = 1;
    for (const b of models) {
        const { positions } = triangles(b);
        const index = new Map<string, number>();
        const verts: string[] = [];
        const faces: string[] = [];
        const corner = (i: number): number => {
            const key = `${positions[i].toPrecision(12)} ${positions[i + 1].toPrecision(12)} ${positions[i + 2].toPrecision(12)}`;
            let n = index.get(key);
            if (n === undefined) {
                n = base + verts.length;
                index.set(key, n);
                verts.push(`v ${positions[i]} ${positions[i + 1]} ${positions[i + 2]}`);
            }
            return n;
        };
        for (let t = 0; t + 8 < positions.length; t += 9) faces.push(`f ${corner(t)} ${corner(t + 3)} ${corner(t + 6)}`);
        lines.push(`o ${b.name.replace(/\s+/g, '_')}`, ...verts, ...faces);
        base += verts.length;
    }
    return `${lines.join('\n')}\n`;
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
    model: ExportModel,
    units: Units,
    options: { faceIds?: readonly string[]; format: 'pdf' | 'svg'; paper: PaperSize; ratio?: number },
): Promise<PaperExport> {
    // The pattern reads lengths as meters. In other units, lay out a copy
    // scaled to meters, so the fitted scale is a standard one at real size.
    const perUnit = METERS_PER_UNIT[units];
    let mesh = model.mesh;
    if (perUnit !== 1) {
        const copied = loadMesh(saveMesh(model.mesh), { tolerances: 'keep' });
        if (!copied.ok) throw new Error(`Could not copy "${model.name}" for the pattern: ${copied.error.message}`);
        mesh = copied.mesh;
        const ids = kernelQuery(mesh)!.faceIds();
        const scaled = await transformEntities(meshVerbContext(mesh), {
            entityIds: [...ids],
            matrix: { elements: [perUnit, 0, 0, 0, 0, perUnit, 0, 0, 0, 0, perUnit, 0, 0, 0, 0, 1] },
        });
        if (!scaled.ok) throw new Error(`Could not scale "${model.name}" to meters for the pattern: ${scaled.error?.message ?? scaled.error?.code ?? 'refused'}.`);
    }
    const paper = paperModel(mesh, options.faceIds && options.faceIds.length > 0 ? [...options.faceIds] : undefined, {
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
