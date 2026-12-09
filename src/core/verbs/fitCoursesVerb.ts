/**
 * Fit courses (plan 113):
 * cover an imported freeform skin with paper courses within a deviation
 * bound, as one undo step.
 *
 * The fit is pure (`analysis/courses/CourseFit.ts`); this verb builds each
 * course panel as a chain of exact cone and cylinder faces with the
 * Developable Brush's builder (`buildDevelopableChain`), and by default
 * replaces the skin with them ("freeform comes in, paper goes out"). It
 * refuses, naming the course and the reason, rather than build a course
 * over the bound; nothing is changed then.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { z } from 'zod';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { Face, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { HalfEdgeMesh as ScratchMesh } from '../half-edge/HalfEdgeMesh';
import { buildDevelopableChain } from '../half-edge/DevelopableChainBuild';
import { fitCourses, type CourseFitResult, type CourseReport } from '../analysis/courses/CourseFit';
import { checkCourseBend, maxCourseSize, type BendMargin, type SheetStock } from '../analysis/SheetStock';
import { sheetStockFromMaterial, validateMaterial } from '../analysis/Material';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbResult } from './VerbCore';

/**
 * The undo entry's name, in the app and headlessly.
 * @internal
 */
export const FIT_COURSES_NAME = 'Fit Courses';

const vec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

/**
 * The operands of {@link fitCoursesVerb}.
 * @internal
 */
export const fitCoursesParams = z.object({
    faceIds: z.array(z.string().min(1)).min(1).describe(
        "The skin: face ids of the mesh, one connected region of curved faces (an imported NURBS or "
        + 'trimmed patch, a bicubic).',
    ),
    bound: z.number().positive().finite().describe('The largest distance from any point of a course to the skin, in model units (0.01 is 10 mm in meters).'),
    up: vec3.optional().describe('The normal of the section planes, [x, y, z]; courses run across it. Default [0, 0, 1]: horizontal courses.'),
    minWidth: z.number().positive().finite().optional().describe('The narrowest course worth building, along its rulings; the fit refuses where the skin needs narrower.'),
    lap: z.number().nonnegative().finite().optional().describe('How far neighboring courses overlap along `up`. Default: the bound.'),
    maxWidth: z.number().positive().finite().optional().describe('The widest course the stock gives (sheet width less kerf).'),
    keepSkin: z.boolean().optional().describe('Keep the skin faces as they are. Default false: the courses replace the skin.'),
    stock: z.record(z.string(), z.unknown()).optional().describe(
        'The sheet material the courses are cut from: one entry of a material library (a sheet stock with a bend limit, '
        + 'as in materials/plywood.json). Courses are no wider than a sheet less its kerf, and the fit refuses where a '
        + 'course bends tighter than the material allows.',
    ),
    grain: z.enum(['along-course', 'across-course']).optional().describe(
        "With `stock`: how the sheet's face grain runs on a course. Default 'along-course'.",
    ),
});

/** @internal */
export type FitCoursesParams = z.infer<typeof fitCoursesParams>;

/**
 * What {@link fitCoursesVerb} made: each course's faces, by course, and
 * its report (width, measured deviation, pieces, panels).
 * @internal
 */
export interface FitCoursesOutcome {
    courses: Array<{ faceIds: string[]; report: CourseReport; bend?: BendMargin }>;
}

/** Meters, in a refusal's words. */
const mm = (x: number) => `${Math.round(x * 1000)} mm`;

/**
 * Each course's tightest bend against `stock`, the courses built into a
 * scratch mesh and read by the sheet stock's bend check (the bend of a
 * course does not depend on its width, so a narrower course is no
 * remedy). Throws `VerbOperandError` (`course-fit.stock`) naming the first
 * course the stock cannot take.
 */
function checkStockBend(fit: CourseFitResult, stock: SheetStock, grain: 'along-course' | 'across-course'): BendMargin[] {
    const scratch = new ScratchMesh();
    const up = fit.up;
    // The grain as one model-space direction a face's samples project to
    // their tangent planes: along the course, the section's tangent there
    // (up × normal); across it, up itself.
    const grainOf = (face: Face) => {
        if (grain === 'across-course') return up;
        const m = faceModel(face, { faces: scratch.faces });
        if (typeof m === 'string' || !m.surf) return undefined;
        const s = m.surf;
        const u = (s.u0 + s.u1) / 2, v = (s.v0 + s.v1) / 2;
        const d = s.partials(u, v);
        const n = new Vector3().crossVectors(d.su, d.sv);
        return n.lengthSq() > 0 ? new Vector3().crossVectors(up, n) : undefined;
    };
    return fit.courses.map((course, k) => {
        const faces: Face[] = [];
        for (const stretch of course.stretches) {
            for (const chain of stretch.chain.chains) faces.push(...(buildDevelopableChain(scratch, chain)?.faces ?? []));
        }
        const check = checkCourseBend(scratch, faces, stock, grainOf);
        const worst = check.worst;
        if (!check.ok) {
            const why = worst
                ? `it bends to a radius of ${mm(worst.radius)}, tighter than the ${mm(worst.required)} ${stock.name} takes there.`
                : 'its bend could not be read.';
            throw new VerbOperandError(`Fit Courses (course ${k + 1}): ${why}`, 'course-fit.stock');
        }
        return worst ? { radius: worst.radius, required: worst.required, margin: worst.margin, ok: worst.ok } : { radius: Infinity, required: Infinity, margin: Infinity, ok: true };
    });
}

/** `value` read as a sheet stock, or a refusal naming why it is not one. */
function readStock(value: unknown): SheetStock {
    const material = validateMaterial(value);
    const stock = typeof material === 'string' ? material : sheetStockFromMaterial(material);
    if (typeof stock === 'string') throw new VerbOperandError(`Fit Courses: ${stock}`, 'course-fit.stock');
    return stock;
}

/**
 * Fit and build the courses in `mesh`, as one {@link SnapshotCommand}.
 * Throws `VerbOperandError` with the fit's refusal code.
 * @internal
 */
export function fitCoursesInMesh(
    ctx: MeshVerbContext,
    mesh: HalfEdgeMesh,
    params: FitCoursesParams,
): FitCoursesOutcome | null {
    const faces: Face[] = params.faceIds.map((id) => {
        const f = mesh.faces.get(id);
        if (!f) throw new VerbOperandError(`Fit Courses: no face ${id} in the mesh.`, 'unknown-face');
        return f;
    });
    const stock = params.stock === undefined ? undefined : readStock(params.stock);
    const grain = params.grain ?? 'along-course';
    // A course is no wider than the stock's sheet less its kerf.
    const sheetWidth = stock ? maxCourseSize(stock, grain).width : Infinity;
    const maxWidth = Math.min(params.maxWidth ?? Infinity, sheetWidth);
    const fit = fitCourses(mesh, faces, {
        bound: params.bound,
        up: params.up ? new Vector3(...params.up) : undefined,
        minWidth: params.minWidth,
        lap: params.lap,
        maxWidth: Number.isFinite(maxWidth) ? maxWidth : undefined,
    });
    if (!fit.ok) {
        const where = fit.course !== undefined ? ` (course ${fit.course + 1})` : '';
        throw new VerbOperandError(`Fit Courses${where}: ${fit.reason}`, fit.code);
    }
    const bends = stock ? checkStockBend(fit, stock, grain) : undefined;
    const out: FitCoursesOutcome = { courses: [] };
    const command = new SnapshotCommand(mesh, () => {
        out.courses = [];
        for (const [k, course] of fit.courses.entries()) {
            const faceIds: string[] = [];
            for (const stretch of course.stretches) {
                for (const chain of stretch.chain.chains) {
                    const built = buildDevelopableChain(mesh, chain);
                    if (!built) throw new Error('Fit Courses: a course panel could not be built');
                    faceIds.push(...built.faces.map((f) => f.id));
                }
            }
            out.courses.push({ faceIds, report: course.report, ...(bends ? { bend: bends[k] } : {}) });
        }
        if (!params.keepSkin) removeSkin(mesh, faces);
    }, FIT_COURSES_NAME);
    return ctx.commandManager.execute(command) ? out : null;
}

/**
 * Take the skin out: its faces, each edge no face outside the skin
 * borders, and each vertex left with no edge. A face, wire or point that
 * shares a corner or an edge with the skin keeps it (deleting the skin's
 * vertices outright cascaded into every neighbor that shared one, and
 * left a neighbor sharing an edge with no outer loop).
 */
function removeSkin(mesh: HalfEdgeMesh, faces: readonly Face[]): void {
    const skin = new Set(faces);
    const ids = new Set<string>();
    const corners = new Set<Vertex>();
    for (const f of faces) {
        ids.add(f.id);
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            corners.add(h.vertex);
            const other = h.twin?.face ?? null;
            if (other !== null && !skin.has(other)) continue;
            ids.add(h.id);
            if (h.twin) ids.add(h.twin.id);
        }
    }
    mesh.deleteEntities(ids);
    const loose = new Set<string>();
    for (const v of corners) if (mesh.vertices.get(v.id) === v && !v.halfEdge) loose.add(v.id);
    if (loose.size > 0) mesh.deleteEntities(loose);
}

/**
 * Fit courses to a skin of the mesh (plan 113).
 * @internal
 */
export function fitCoursesVerb(ctx: MeshVerbContext, params: FitCoursesParams): Promise<VerbResult<FitCoursesOutcome>> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb<FitCoursesOutcome>(ctx, {
        name: FIT_COURSES_NAME,
        mesh,
        body: () => {
            const m = mesh ?? activeMesh(ctx);
            const made = fitCoursesInMesh(ctx, m, params);
            return made ? { committed: true, value: made } : { committed: false };
        },
    });
}
