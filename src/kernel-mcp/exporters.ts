/**
 * Files an agent can hand to someone: STEP (exact surfaces, for CAD and
 * fabrication), STL and OBJ (triangles, for printing and viewers), and a
 * paper pattern (every face laid flat with numbered seams, as PDF or SVG).
 */
import {
    kernelTessellation,
    paperModel,
    paperPageSVG,
    paperPDF,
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

function triangles(body: ExportBody): Triangles {
    const frame = kernelTessellation(body.mesh).frame({ curvature: false, faceDebug: false });
    const positions: number[] = [];
    for (const f of frame.faces) {
        for (let i = 0; i < 3 * f.triangleVertexCount; i++) positions.push(f.positions[i]);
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
    /** Model-to-paper ratio, in the model's units (1 is full size, 0.02 is 1:50). */
    ratio: number;
}

/**
 * A paper pattern of one body: each face laid flat, seams numbered, flaps
 * on the seams, on pages at a standard scale. PDF: one file; SVG: one per page.
 * `ratio` is model-to-paper in the model's units; omitted, the largest
 * standard scale at which every part fits a page.
 */
export function exportPaper(
    body: ExportBody,
    units: Units,
    options: { faceIds?: readonly string[]; format: 'pdf' | 'svg'; paper: PaperSize; ratio?: number },
): PaperExport {
    // The pattern reads lengths as meters: a ratio in the model's units is that much of a meter.
    const perUnit = METERS_PER_UNIT[units];
    const model = paperModel(body.mesh, options.faceIds && options.faceIds.length > 0 ? [...options.faceIds] : undefined, {
        paper: { size: options.paper },
        scale: options.ratio === undefined ? 'fit' : options.ratio * perUnit,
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
            width: r(maxX - minX), height: r(maxY - minY), area: r(area),
            exact: island.pieces.every((p) => p.exact),
        };
    });
    const common = { pages: model.pages.length, parts: model.pattern.islands.length, pieces, refused, ratio: model.scale / perUnit };
    if (options.format === 'pdf') return { ...common, pdf: paperPDF(model, body.name) };
    return { ...common, svgPages: model.pages.map((p) => paperPageSVG(p)) };
}
