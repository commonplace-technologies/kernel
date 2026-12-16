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
import { METERS_PER_UNIT, type Units } from './model';

export interface ExportBody {
    name: string;
    mesh: HalfEdgeMesh;
}

interface Triangles {
    name: string;
    positions: number[];
}

/** Every face's fill triangles, in double precision (the display frame is single precision). */
function triangles(body: ExportBody): Triangles {
    const q = kernelQuery(body.mesh)!;
    const positions: number[] = [];
    for (const id of q.faceIds()) {
        const p = q.faceTriangles(id);
        if (p) for (let i = 0; i < p.length; i++) positions.push(p[i]);
    }
    return { name: body.name, positions };
}

/** STEP: the bodies as one part, in the model's units, faces exact where the kernel holds them exactly. */
export function exportStep(bodies: readonly ExportBody[], units: Units, name: string): { text: string; summary: unknown } {
    const s = METERS_PER_UNIT[units];
    // writeStep reads each mesh in meters: scale the model's numbers to meters, and write the file in its units.
    const matrix = [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
    const result = writeStep(bodies.map((b) => ({ mesh: b.mesh, matrix })), { name, units });
    return { text: result.text, summary: result.summary };
}

/** Binary STL of every body's triangles. */
export function exportStl(bodies: readonly ExportBody[]): Uint8Array {
    const all = bodies.flatMap((b) => triangles(b).positions);
    const count = all.length / 9;
    const out = new Uint8Array(84 + 50 * count);
    const view = new DataView(out.buffer);
    const header = 'Commonplace kernel STL';
    for (let i = 0; i < header.length; i++) out[i] = header.charCodeAt(i);
    view.setUint32(80, count, true);
    for (let t = 0; t < count; t++) {
        const p = all.slice(9 * t, 9 * t + 9);
        const ux = p[3] - p[0], uy = p[4] - p[1], uz = p[5] - p[2];
        const vx = p[6] - p[0], vy = p[7] - p[1], vz = p[8] - p[2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const l = Math.hypot(nx, ny, nz) || 1;
        nx /= l; ny /= l; nz /= l;
        const base = 84 + 50 * t;
        [nx, ny, nz, ...p].forEach((v, k) => view.setFloat32(base + 4 * k, v, true));
        view.setUint16(base + 48, 0, true);
    }
    return out;
}

/** Wavefront OBJ: one object per body, its triangles welded by position. */
export function exportObj(bodies: readonly ExportBody[]): string {
    const lines = ['# Commonplace kernel OBJ'];
    let base = 1;
    for (const b of bodies) {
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
    /** Each piece laid flat, in model units: the faces in it, its extent on the sheet and its area. */
    pieces: { faces: number; width: number; height: number; area: number; exact: boolean }[];
    /** Faces that could not be laid flat, with the kernel's reason. */
    refused: { faceId: string; code: string; message: string }[];
    /** Model-to-paper ratio (1 is full size, 0.02 is 1:50). */
    ratio: number;
}

/**
 * A paper pattern of one body: each face laid flat, seams numbered, flaps
 * on the seams, on pages at a standard scale. PDF: one file; SVG: one per page.
 * `ratio` is model-to-paper (0.02 is 1:50); omitted, the largest
 * standard scale at which every part fits a page.
 */
export async function exportPaper(
    body: ExportBody,
    units: Units,
    options: { faceIds?: readonly string[]; format: 'pdf' | 'svg'; paper: PaperSize; ratio?: number },
): Promise<PaperExport> {
    // The pattern reads lengths as meters. In other units, lay out a copy
    // scaled to meters, so the fitted scale is a standard one at real size.
    const perUnit = METERS_PER_UNIT[units];
    let mesh = body.mesh;
    if (perUnit !== 1) {
        const copied = loadMesh(saveMesh(body.mesh), { tolerances: 'keep' });
        if (!copied.ok) throw new Error(`Could not copy "${body.name}" for the pattern: ${copied.error.message}`);
        mesh = copied.mesh;
        const ids = kernelQuery(mesh)!.faceIds();
        const scaled = await transformEntities(meshVerbContext(mesh), {
            entityIds: [...ids],
            matrix: { elements: [perUnit, 0, 0, 0, 0, perUnit, 0, 0, 0, 0, perUnit, 0, 0, 0, 0, 1] },
        });
        if (!scaled.ok) throw new Error(`Could not scale "${body.name}" to meters for the pattern: ${scaled.error?.message ?? scaled.error?.code ?? 'refused'}.`);
    }
    const model = paperModel(mesh, options.faceIds && options.faceIds.length > 0 ? [...options.faceIds] : undefined, {
        paper: { size: options.paper },
        scale: options.ratio ?? 'fit',
    });
    const refused = model.pattern.refused.map((r) => {
        const x = r as unknown as { faceId?: string; code?: string; message?: string };
        return { faceId: String(x.faceId ?? ''), code: String(x.code ?? ''), message: String(x.message ?? '') };
    });
    const pieces = model.pattern.islands.map((island) => {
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
    const common = { pages: model.pages.length, parts: model.pattern.islands.length, pieces, refused, ratio: model.scale };
    if (options.format === 'pdf') return { ...common, pdf: paperPdf(model, body.name) };
    return { ...common, svgPages: model.pages.map((p) => paperPageSvg(p)) };
}
