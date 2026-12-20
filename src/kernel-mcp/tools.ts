/**
 * The tools an agent builds a scene with: the kernel's verbs, a few
 * conveniences over them (a box, a cylinder, moving a model), reads that
 * answer "which face is the top?", a picture of the scene, and exports.
 *
 * Every edit is one kernel verb run with the postcondition gate on, so it
 * either commits a valid model or returns the kernel's refusal (a code and
 * a sentence) and leaves the model as it was. Each edit answers with the
 * ids it made and removed, so the agent can name what it just made.
 */
import { z } from 'zod';
import {
    computeMassProperties,
    draw,
    develop,
    erase,
    fillet,
    fold,
    intersect,
    kernelQuery,
    loadMesh,
    loft,
    markCrease,
    move,
    offset,
    patch,
    revolve,
    saveMesh,
    skin,
    subtract,
    sweep,
    transformEntities,
    unite,
    toleranceContext,
    validate,
    type HalfEdgeMesh,
    type MeshVerbContext,
    type VerbResult,
} from '@commonplace-technologies/kernel';
import { exportObj, exportPaper, exportStep, exportStl } from './exporters';
import { bezierThrough, placement, type Mat4 } from './geometry';
import { modelSummary, boundsOf, facesOf, facesOfRaw, round, roundFace, roundV, type FaceInfo } from './read';
import { MODEL_NAME, UNITS, adoptMesh, entryOf, type Scene, type SceneEntry, type Units } from './scene';
import { defineTool, errorResult, okResult, type ToolDefinition, type ToolResult } from './protocol';
import { VIEWS, renderImage, type Raster, type Vec3, type ViewName } from './render';

/**
 * What the tools work on: the open scene, where it is saved, and whether it
 * may change, with the few things that differ by host (a file system under
 * Node, downloads in a browser), so the tools themselves touch neither.
 */
export interface Session {
    /** The open scene. */
    readonly scene?: Scene;
    /**
     * The open scene, by its earlier name.
     * @deprecated Give `scene`; this field goes in 0.3.0.
     */
    readonly model?: Scene;
    /** The scene file, as answers name it. Exports go beside it. */
    readonly path: string;
    /** Whether the tools may change the scene. When false, only the tools that read and export are offered. */
    readonly editable: boolean;
    /** Write the scene to `path`. */
    save: () => Promise<void>;
    /**
     * Write an export and answer where it went. `asked`: the file name or
     * path the agent gave, if any; else the host names it from the scene's
     * file and `suffix` ("step", "main.pattern.pdf"). Throws a sentence the
     * agent can read when the place is not allowed.
     */
    writeExport: (asked: string | undefined, suffix: string, data: string | Uint8Array) => Promise<string>;
    /** A rendered picture as PNG bytes. */
    encodePng: (raster: Raster) => Promise<Uint8Array>;
}

/** The session's scene, whichever field the host gave it in. */
export function sceneOf(session: Session): Scene {
    const scene = session.scene ?? session.model;
    if (!scene) throw new Error('The session has no scene.');
    return scene;
}

/** The models of a scene as the tools hold them, in the order they were made. */
function entriesOf(scene: Scene): SceneEntry[] {
    return scene.list().map((m) => entryOf(scene, m.name)!);
}

/** Bytes as base64, in any host (`btoa` is in browsers and in Node 16 and later). */
function base64(bytes: Uint8Array): string {
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
}

/** A string whose characters are bytes (the PDF writer's output) as those bytes. */
const latin1 = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const point = (what: string) => vec3.describe(`${what}, as [x, y, z] in scene units (Z is up).`);
const id = z.string().min(1);
const modelName = z.string().regex(MODEL_NAME).default('main')
    .describe('The model to work on. Default "main". Drawing into a model that does not exist makes it.');
const existingModel = z.string().min(1).default('main').describe('The model to work on. Default "main".');


// --- running an edit ---------------------------------------------------------

/** The ids an edit made and removed, with edges named once (by their canonical id). */
function idsOf(mesh: HalfEdgeMesh, r: VerbResult<unknown>): Record<string, unknown> {
    const q = kernelQuery(mesh)!;
    const edges = (halfEdges: readonly string[], live: boolean): string[] => {
        const set = new Set<string>();
        for (const h of halfEdges) {
            const e = live ? q.edgeIdOf(h) : h;
            if (e) set.add(e);
        }
        return [...set];
    };
    const createdFaces = r.created.faces.filter((f) => q.kindOf(f) === 'face');
    return {
        created: {
            faces: createdFaces,
            edges: edges(r.created.halfEdges, true),
            vertices: r.created.vertices.filter((v) => q.kindOf(v) === 'vertex'),
        },
        removed: { faces: r.removed.faces.length, edges: Math.ceil(r.removed.halfEdges.length / 2), vertices: r.removed.vertices.length },
    };
}

function noticesOf(r: VerbResult<unknown>): string[] {
    return (r.notices ?? []).map((n) => (n as { message?: string }).message ?? String(n)).filter((m) => m.length > 0);
}

function refusal(label: string, r: VerbResult<unknown>): ToolResult {
    const reason = (r.error?.message ?? 'no reason given').replace(/[.\s]+$/, '');
    return errorResult(`${label} refused [${r.error?.code ?? 'refused'}]: ${reason}. The model is unchanged.`, {
        code: r.error?.code ?? 'refused',
        message: r.error?.message ?? '',
    });
}

function needModel(scene: Scene, name: string): ToolResult | null {
    if (scene.has(name)) return null;
    const names = scene.list().map((b) => b.name);
    return errorResult(`There is no model "${name}". Models: ${names.length > 0 ? names.join(', ') : 'none yet'}.`, { code: 'unknown-model' });
}

/**
 * Run one verb on one model as one step of the history. `make`: the model may
 * be new (a drawing verb makes it).
 */
async function runVerb(
    session: Session,
    label: string,
    name: string,
    make: boolean,
    verb: (ctx: MeshVerbContext, mesh: HalfEdgeMesh) => Promise<VerbResult<unknown>>,
    describe?: (value: unknown, mesh: HalfEdgeMesh) => Record<string, unknown>,
): Promise<ToolResult> {
    const scene = sceneOf(session);
    if (!make) {
        const missing = needModel(scene, name);
        if (missing) return missing;
    }
    const r = await scene.step(label, [name], async () => {
        scene.ensure(name);
        const model = entryOf(scene, name)!;
        const result = await verb(model.ctx, model.mesh);
        return { changed: result.ok, result };
    });
    if (!r.ok) return refusal(label, r);
    const model = entryOf(scene, name)!;
    const ids = idsOf(model.mesh, r);
    const createdFaces = (ids.created as { faces: string[] }).faces;
    const notices = noticesOf(r);
    return okResult(`${label}: done in model "${name}".`, {
        model: name,
        ...ids,
        ...(createdFaces.length > 0 && createdFaces.length <= 24 ? { faces: facesOf(model.mesh, createdFaces) } : {}),
        ...(describe ? describe(r.value, model.mesh) : r.value !== undefined ? { value: r.value } : {}),
        ...(notices.length > 0 ? { notices } : {}),
    });
}

const curveInput = {
    controls: z.tuple([vec3, vec3, vec3, vec3]).optional().describe('Four Bézier control points: start, handle, handle, end.'),
    through: z.tuple([vec3, vec3, vec3, vec3]).optional().describe('Instead of controls: four points the curve passes through, in order, the first and last its ends.'),
};

function controlsOf(input: { controls?: [Vec3, Vec3, Vec3, Vec3]; through?: [Vec3, Vec3, Vec3, Vec3] }): [Vec3, Vec3, Vec3, Vec3] | null {
    if (input.controls && !input.through) return input.controls;
    if (input.through && !input.controls) return bezierThrough(input.through);
    return null;
}

const matrixOf = (elements: Mat4) => ({ elements });

const rotateParam = z.object({
    axis: vec3.refine((a) => Math.hypot(...a) > 0, 'The rotation axis has no length.').describe('The axis direction, [x, y, z]. [0, 0, 1] turns about the vertical.'),
    degrees: z.number().describe('The angle in degrees, right-handed about the axis.'),
}).describe('A rotation about `about` (default the origin).');

// --- the tools ---------------------------------------------------------------

export function buildTools(session: Session): ToolDefinition[] {
    const scene = sceneOf(session);
    const reads: ToolDefinition[] = [
        defineTool({
            name: 'scene_summary',
            title: 'Scene summary',
            description: 'The models in the scene, each with its face, edge and vertex counts, whether it is a closed solid, its volume, '
                + 'surface area and bounding box; the units; the undo history. Start here.',
            input: z.object({}),
            readOnly: true,
            run: async () => {
                const models = scene.list().map((b) => modelSummary(scene, b.name));
                return okResult(models.length === 0 ? 'The scene is empty.' : `${models.length} model(s).`, {
                    units: scene.units,
                    models,
                    unsaved: scene.dirty,
                    undo: scene.history().slice(0, 10),
                    file: session.path,
                });
            },
        }),
        defineTool({
            name: 'list_faces',
            title: 'List faces',
            description: 'The faces of a model with id, surface kind, flat or not, outward normal (flat faces), area and center. '
                + 'Filter with `facing` (an outward direction, e.g. [0, 0, 1] for faces looking up) and sort by distance from `near`. '
                + 'This is how to find a face id to push, draw on or erase.',
            input: z.object({
                model: existingModel,
                facing: vec3.optional().describe('Only flat faces whose outward normal is within `withinDegrees` of this direction.'),
                withinDegrees: z.number().min(0).max(180).default(10),
                near: vec3.optional().describe('Sort by the distance of each face center from this point, nearest first.'),
                limit: z.number().int().min(1).max(500).default(60),
            }),
            readOnly: true,
            run: async ({ model, facing, withinDegrees, near, limit }) => {
                const missing = needModel(scene, model);
                if (missing) return missing;
                let faces = facesOfRaw(entryOf(scene, model)!.mesh);
                if (facing) {
                    const l = Math.hypot(...facing);
                    if (l === 0) return errorResult('`facing` has no length.', { code: 'invalid-input' });
                    // The angle between unit normals, with the kernel's angular tolerance as slack.
                    const limit = (withinDegrees * Math.PI) / 180 + toleranceContext.angular;
                    faces = faces.filter((f) => {
                        if (!f.normal) return false;
                        const c = (f.normal[0] * facing[0] + f.normal[1] * facing[1] + f.normal[2] * facing[2]) / l;
                        return Math.acos(Math.min(1, Math.max(-1, c))) <= limit;
                    });
                }
                if (near) {
                    const d = (f: FaceInfo) => (f.center.length === 3 ? Math.hypot(f.center[0] - near[0], f.center[1] - near[1], f.center[2] - near[2]) : Infinity);
                    faces = [...faces].sort((a, b) => d(a) - d(b));
                }
                const total = faces.length;
                return okResult(`${total} face(s)${total > limit ? `, first ${limit} shown` : ''}.`, { model, total, faces: faces.slice(0, limit).map(roundFace) });
            },
        }),
        defineTool({
            name: 'list_edges',
            title: 'List edges',
            description: 'The edges of a model, or of one face: id, curve kind, start and end points, length, and whether it is a wire '
                + '(no face on either side, as a path or rail is). Use it to find edge ids for sweep paths, loft rails, skin, fillet and creases.',
            input: z.object({
                model: existingModel,
                faceId: id.optional().describe('Only the edges around this face (its holes too).'),
                wiresOnly: z.boolean().default(false),
                limit: z.number().int().min(1).max(500).default(80),
            }),
            readOnly: true,
            run: async ({ model, faceId, wiresOnly, limit }) => {
                const missing = needModel(scene, model);
                if (missing) return missing;
                const q = kernelQuery(entryOf(scene, model)!.mesh)!;
                let ids: string[];
                if (faceId) {
                    const f = q.face(faceId);
                    if (!f) return errorResult(`No face ${faceId} in model "${model}".`, { code: 'unknown-face' });
                    ids = [...new Set(f.edgeIds.map((e) => q.edgeIdOf(e) ?? e))];
                } else {
                    ids = q.edgeIds();
                }
                const edges = ids.map((e) => {
                    const r = q.edge(e);
                    if (!r) return null;
                    const a = q.edgePointAt(e, 0), b = q.edgePointAt(e, 1);
                    return {
                        id: e, curve: r.curve, wire: r.wire, faces: r.faceIds.length,
                        start: a ? roundV(a) : null, end: b ? roundV(b) : null, length: round(q.edgeLength(e) ?? 0),
                    };
                }).filter((e): e is NonNullable<typeof e> => e !== null && (!wiresOnly || e.wire));
                return okResult(`${edges.length} edge(s)${edges.length > limit ? `, first ${limit} shown` : ''}.`, { model, total: edges.length, edges: edges.slice(0, limit) });
            },
        }),
        defineTool({
            name: 'describe',
            title: 'Describe an entity',
            description: 'Everything the kernel reads about one face, edge or vertex: its record and, for a face or edge, its exact '
                + 'surface or curve (plane, cylinder, arc, …).',
            input: z.object({ model: existingModel, id: id.describe('A face, edge (either half-edge) or vertex id.') }),
            readOnly: true,
            run: async ({ model, id: eid }) => {
                const missing = needModel(scene, model);
                if (missing) return missing;
                const q = kernelQuery(entryOf(scene, model)!.mesh)!;
                const kind = q.kindOf(eid);
                if (kind === 'face') return okResult(`Face ${eid}.`, { kind, record: q.face(eid), surface: q.faceSurface(eid), geometry: facesOf(entryOf(scene, model)!.mesh, [eid])[0] });
                if (kind === 'edge') return okResult(`Edge ${eid}.`, { kind, record: q.edge(eid), curve: q.edgeCurve(eid), length: q.edgeLength(eid) });
                if (kind === 'vertex') return okResult(`Vertex ${eid}.`, { kind, record: q.vertex(eid) });
                return errorResult(`No entity ${eid} in model "${model}".`, { code: 'unknown-id' });
            },
        }),
        defineTool({
            name: 'pick',
            title: 'Pick along a ray',
            description: 'The first face a ray meets, with the point it meets it at: e.g. from [x, y, 100] looking [0, 0, -1] '
                + 'finds the face on top at (x, y).',
            input: z.object({
                model: existingModel,
                from: point('Where the ray starts'),
                direction: vec3.describe('The direction it looks, [x, y, z].'),
            }),
            readOnly: true,
            run: async ({ model, from, direction }) => {
                const missing = needModel(scene, model);
                if (missing) return missing;
                const mesh = entryOf(scene, model)!.mesh;
                const hit = kernelQuery(mesh)!.pickFace(from, direction);
                if (!hit) return okResult('The ray meets no face.', { hit: null });
                return okResult(`The ray meets face ${hit.faceId}.`, { hit: { faceId: hit.faceId, point: roundV(hit.point), distance: round(hit.distance) }, face: facesOf(mesh, [hit.faceId])[0] });
            },
        }),
        defineTool({
            name: 'measure',
            title: 'Measure and check',
            description: "A model's volume, surface area, center of mass and bounds, and the kernel validator's verdict (problems, if any).",
            input: z.object({ model: existingModel }),
            readOnly: true,
            run: async ({ model }) => {
                const missing = needModel(scene, model);
                if (missing) return missing;
                const mesh = entryOf(scene, model)!.mesh;
                const mass = computeMassProperties(mesh);
                const check = validate(mesh, { expectClosed: mass.closed });
                return okResult(`Model "${model}": ${mass.closed ? `closed solid, volume ${round(mass.volume)}` : 'open (a sheet or wires)'}, `
                    + `${check.ok ? 'valid' : `${check.problems.length} validator problem(s)`}.`, {
                    closed: mass.closed,
                    volume: mass.closed ? round(mass.volume) : null,
                    area: round(mass.area),
                    centroid: mass.closed ? roundV(mass.centroid) : roundV(mass.areaCentroid),
                    shells: mass.shells.length,
                    bounds: boundsOf(mesh),
                    valid: check.ok,
                    problems: check.problems.slice(0, 10).map((p) => p.message),
                    units: scene.units,
                });
            },
        }),
        defineTool({
            name: 'view',
            title: 'Look at the scene',
            description: 'A picture of the scene (PNG): faces shaded, edges drawn, each model its own color. Look after each few edits '
                + 'to check the shape is what you meant.',
            input: z.object({
                view: z.enum(Object.keys(VIEWS) as [ViewName, ...ViewName[]]).default('iso')
                    .describe('iso looks from the front right, above; top looks down; front looks along +Y.'),
                direction: vec3.optional().describe('Instead of `view`: the direction the camera looks along.'),
                models: z.array(z.string()).optional().describe('Only these models. Default all.'),
                size: z.number().int().min(128).max(1600).default(640),
            }),
            readOnly: true,
            run: async ({ view, direction, models, size }) => {
                const chosen = entriesOf(scene).filter((b) => !models || models.includes(b.name));
                const raster = renderImage(chosen, { direction: direction ?? [...VIEWS[view]] as Vec3, size });
                if (!raster) return okResult('There is nothing to draw yet.');
                const png = await session.encodePng(raster);
                const colors = ['tan', 'blue', 'red', 'green', 'violet', 'yellow'];
                const legend = chosen.map((b, i) => `${b.name}: ${colors[i % colors.length]}`).join(', ');
                return {
                    content: [
                        { type: 'image', data: base64(png), mimeType: 'image/png' },
                        { type: 'text', text: `View ${direction ? JSON.stringify(direction) : view}. ${legend}.` },
                    ],
                };
            },
        }),
    ];

    const exportsTools = buildExportTools(session);
    if (!session.editable) return [...reads, ...exportsTools];

    const edits: ToolDefinition[] = [
        defineTool({
            name: 'make_box',
            title: 'Make a box',
            description: 'A closed box with its sides along the axes, from one corner and its size. For a box turned in plan, '
                + 'make it and then turn it with transform_model.',
            input: z.object({
                model: modelName,
                corner: point('The corner with the smallest x, y and z'),
                size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]).describe('[width along x, depth along y, height along z].'),
            }),
            run: ({ model, corner: c, size: [w, d, h] }) => runVerb(session, 'Box', model, true, (ctx) => draw.cuboid(ctx, {
                base: { kind: 'rectangle', corners: [c, [c[0] + w, c[1], c[2]], [c[0] + w, c[1] + d, c[2]], [c[0], c[1] + d, c[2]]] },
                height: h,
            })),
        }),
        defineTool({
            name: 'make_cylinder',
            title: 'Make a cylinder',
            description: 'A closed cylinder (or a wedge of one) from the center of its base, radius, height and axis.',
            input: z.object({
                model: modelName,
                center: point('The center of the base'),
                radius: z.number().positive(),
                height: z.number().positive(),
                axis: vec3.default([0, 0, 1]).describe('The direction the cylinder rises along. Default up, [0, 0, 1].'),
                sweepDegrees: z.number().gt(0).max(360).default(360).describe('Less than 360 makes a wedge.'),
            }),
            run: ({ model, center, radius, height, axis, sweepDegrees }) => {
                const l = Math.hypot(...axis);
                if (l < 1e-12) return Promise.resolve(errorResult('The axis has no length.', { code: 'invalid-input' }));
                const n: Vec3 = [axis[0] / l, axis[1] / l, axis[2] / l];
                const helper: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
                // A direction square to the axis, for the rim point.
                let u: Vec3 = [helper[1] * n[2] - helper[2] * n[1], helper[2] * n[0] - helper[0] * n[2], helper[0] * n[1] - helper[1] * n[0]];
                const ul = Math.hypot(...u);
                u = [u[0] / ul, u[1] / ul, u[2] / ul];
                const rim: Vec3 = [center[0] + radius * u[0], center[1] + radius * u[1], center[2] + radius * u[2]];
                return runVerb(session, 'Cylinder', model, true, (ctx) => draw.cuboid(ctx, {
                    base: { kind: 'sector', center, rim, normal: n, sweepDegrees },
                    height,
                }));
            },
        }),
        defineTool({
            name: 'draw_line',
            title: 'Draw lines',
            description: 'A polyline through the points. Closed and flat, it makes a face (a profile to push, revolve or loft). '
                + 'Open, it makes wires (a path to sweep along, a rail). Points on an existing vertex weld to it; a line drawn '
                + 'across a face divides the face, so drawing on a face is how to mark a region to push or pull.',
            input: z.object({
                model: modelName,
                points: z.array(vec3).min(2).describe('The points in order, [x, y, z] in scene units.'),
                closed: z.boolean().default(false).describe('Join the last point back to the first (at least three points).'),
                onFaceId: id.optional().describe('A curved face to draw on (a cylinder wall, a ruled face); the points must lie on it.'),
            }),
            run: ({ model, points, closed, onFaceId }) => runVerb(session, 'Line', model, true, (ctx) => draw.line(ctx, {
                points, closed, ...(onFaceId ? { surfaceHostFaceId: onFaceId } : {}),
            }), (value) => ({ vertexIds: (value as { vertexIds?: string[] } | undefined)?.vertexIds })),
        }),
        defineTool({
            name: 'draw_rectangle',
            title: 'Draw a rectangle',
            description: 'A rectangular face from its four corners in order (its sides must meet at right angles). Drawn on a '
                + 'face, it divides that face: then push the new face with offset.',
            input: z.object({ model: modelName, corners: z.tuple([vec3, vec3, vec3, vec3]).describe('The corners in order around it.') }),
            run: ({ model, corners }) => runVerb(session, 'Rectangle', model, true, (ctx) => draw.rectangle(ctx, { corners })),
        }),
        defineTool({
            name: 'draw_circle',
            title: 'Draw a circle',
            description: 'A circular face. With `onFaceId` it is drawn on that face (flat or a curved wall) and divides it, '
                + 'ready to push into a hole or a boss.',
            input: z.object({
                model: modelName,
                center: point('The center'),
                radius: z.number().positive(),
                normal: vec3.default([0, 0, 1]).describe("The circle's plane normal. Ignored on a face, which gives the plane."),
                onFaceId: id.optional().describe('A face to draw on: the center must lie on it.'),
            }),
            run: ({ model, center, radius, normal, onFaceId }) => runVerb(session, 'Circle', model, true, (ctx) => draw.circle(ctx, {
                center, radius, ...(onFaceId ? { hostFaceId: onFaceId } : { normal }),
            })),
        }),
        defineTool({
            name: 'draw_arc',
            title: 'Draw an arc',
            description: 'A circular arc through three points: a wire, for paths, rails and profiles.',
            input: z.object({ model: modelName, start: point('The start'), through: point('A point between the ends'), end: point('The end') }),
            run: ({ model, start, through, end }) => runVerb(session, 'Arc', model, true, (ctx) => draw.arc(ctx, { start, through, end })),
        }),
        defineTool({
            name: 'draw_curve',
            title: 'Draw a curve',
            description: 'A cubic Bézier curve, from four control points or four points it passes through: a wire, for rails and paths.',
            input: z.object({ model: modelName, ...curveInput }),
            run: ({ model, ...input }) => {
                const controls = controlsOf(input);
                if (!controls) return Promise.resolve(errorResult('Give controls or through, one of them.', { code: 'invalid-input' }));
                return runVerb(session, 'Curve', model, true, (ctx) => draw.curve(ctx, { controls }));
            },
        }),
        defineTool({
            name: 'offset',
            title: 'Offset (push, pull, walls)',
            description: 'One verb, seven modes. push: move ONE face along its normal; positive pulls out (extends the solid or '
                + 'extrudes a flat face into a solid), negative pushes in (a pocket, or a hole when it reaches the far side). '
                + 'move: faces along their normals, neighbors following. wall: give sheet faces a thickness. inset: draw a '
                + "face's outline again inside it (a frame). chain: the offset of an open flat chain of edges. group/ladder: "
                + 'sweep loose edges or vertices by a vector into faces or edges.',
            input: z.object({
                model: existingModel,
                mode: z.enum(['push', 'move', 'wall', 'inset', 'chain', 'group', 'ladder']).default('push'),
                faceIds: z.array(id).optional().describe('push and inset: exactly one face; move and wall: one or more.'),
                edgeIds: z.array(id).optional().describe('chain: the chain; group: loose edges; ladder: one edge.'),
                vertexIds: z.array(id).optional().describe('group: loose vertices; ladder: one vertex.'),
                distance: z.number().optional().describe('push, move, wall, inset, chain: how far, in scene units.'),
                vector: vec3.optional().describe('group and ladder: the offset vector.'),
                shear: vec3.optional().describe('push only: also slide the moved face by this vector in its plane, so the walls lean.'),
                toward: vec3.optional().describe('chain only: a point on the side to offset to.'),
            }),
            run: ({ model, ...params }) => runVerb(session, `Offset (${params.mode})`, model, false, (ctx) => offset(ctx, params)),
        }),
        defineTool({
            name: 'revolve',
            title: 'Revolve',
            description: 'Turn a profile about an axis: a closed profile face makes a solid of revolution (a ring, a vase, a column '
                + 'base); an open chain of wires makes a shell (a dome). The profile must lie on one side of the axis.',
            input: z.object({
                model: existingModel,
                profileFaceId: id.optional().describe('A face to revolve (give this or wireEdgeIds).'),
                wireEdgeIds: z.array(id).optional().describe('The edges of an open chain of wires to revolve.'),
                axisFrom: point('A point on the axis'),
                axisTo: point('A second point on the axis'),
                degrees: z.number().gt(0).max(360).default(360),
            }),
            run: ({ model, profileFaceId, wireEdgeIds, axisFrom, axisTo, degrees }) => {
                if (!profileFaceId === !wireEdgeIds) return Promise.resolve(errorResult('Give profileFaceId or wireEdgeIds, one of them.', { code: 'invalid-input' }));
                const profile = profileFaceId ? { kind: 'face' as const, faceId: profileFaceId } : { kind: 'wire' as const, edgeIds: wireEdgeIds! };
                return runVerb(session, 'Revolve', model, false, (ctx) => revolve(ctx, { profile, axis: { from: axisFrom, to: axisTo }, degrees }));
            },
        }),
        defineTool({
            name: 'loft',
            title: 'Loft',
            description: 'A solid from one profile face to one or more others, in order (a tapering tower, a transition). '
                + 'The target faces are consumed; the source stays as the bottom.',
            input: z.object({
                model: existingModel,
                sourceFaceId: id,
                targetFaceIds: z.array(id).min(1),
                railEdgeIds: z.array(id).optional().describe('Guide rails: loose edges from a source corner to the matching last-target corner.'),
            }),
            run: ({ model, sourceFaceId, targetFaceIds, railEdgeIds }) => runVerb(session, 'Loft', model, false, (ctx) => loft(ctx, {
                sourceFaceId, targetFaceIds, ...(railEdgeIds ? { railEdgeIds } : {}),
            })),
        }),
        defineTool({
            name: 'sweep',
            title: 'Sweep along a path',
            description: 'Sweep a profile face along a path of wires (draw the path with draw_line, draw_arc or draw_curve): a '
                + 'handrail, a molding, a pipe. The path is consumed.',
            input: z.object({
                model: existingModel,
                profileFaceId: id,
                pathEdgeIds: z.array(id).min(1).describe("The path's edges, any order."),
                orientation: z.enum(['follow', 'keep']).default('follow').describe('follow turns the profile with the path; keep does not.'),
            }),
            run: ({ model, orientation, ...params }) => runVerb(session, 'Sweep', model, false, (ctx) => sweep(ctx, params, { orientation })),
        }),
        defineTool({
            name: 'skin',
            title: 'Skin between two edges',
            description: 'The ruled face between two edges (rails): a paper surface, made of straight lines from one rail to the '
                + 'other. Two curves drawn with draw_curve make a curved sheet.',
            input: z.object({ model: existingModel, railA: id.describe('The first edge.'), railB: id.describe('The second edge.') }),
            run: ({ model, railA, railB }) => runVerb(session, 'Skin', model, false, (ctx) => skin(ctx, { firstRailEdgeId: railA, secondRailEdgeId: railB })),
        }),
        defineTool({
            name: 'develop',
            title: 'Make a paper surface',
            description: 'A developable sheet (bends from flat stock without stretching) from a cubic rail and a ruling family: '
                + 'cylindrical (the rail moved by `offset` is the other edge) or conic (the rail scaled about `apex`). Thicken it '
                + 'with offset mode wall or push; lay it flat with export_paper_pattern.',
            input: z.object({
                model: modelName,
                rail: z.tuple([vec3, vec3, vec3, vec3]).optional().describe("The rail's four Bézier control points."),
                railThrough: z.tuple([vec3, vec3, vec3, vec3]).optional().describe('Instead of rail: four points the rail passes through, its ends first and last.'),
                family: z.discriminatedUnion('kind', [
                    z.object({ kind: z.literal('cylindrical'), offset: vec3.describe('The ruling vector: the far edge is the rail moved by it.') }),
                    z.object({ kind: z.literal('conic'), apex: vec3, scale: z.number().describe('Scale about the apex taking the rail to its partner; not 0 or 1.') }),
                ]),
            }),
            run: ({ model, rail, railThrough, family }) => {
                const controls = controlsOf({ controls: rail, through: railThrough });
                if (!controls) return Promise.resolve(errorResult('Give rail or railThrough, one of them.', { code: 'invalid-input' }));
                return runVerb(session, 'Develop', model, true, (ctx) => develop(ctx, { rail: controls, family }));
            },
        }),
        defineTool({
            name: 'fillet',
            title: 'Round an edge',
            description: 'Round a straight edge between two flat faces of a solid (edgeId), or the corner between two straight '
                + 'lines (firstEdgeId and secondEdgeId), at a radius.',
            input: z.object({
                model: existingModel,
                edgeId: id.optional(),
                firstEdgeId: id.optional(),
                secondEdgeId: id.optional(),
                radius: z.number().positive(),
            }),
            run: ({ model, edgeId, firstEdgeId, secondEdgeId, radius }) => {
                if (edgeId) return runVerb(session, 'Fillet', model, false, (ctx) => fillet(ctx, { edgeId, radius }));
                if (firstEdgeId && secondEdgeId) return runVerb(session, 'Fillet', model, false, (ctx) => fillet(ctx, { firstEdgeId, secondEdgeId, radius }));
                return Promise.resolve(errorResult('Give edgeId, or firstEdgeId and secondEdgeId.', { code: 'invalid-input' }));
            },
        }),
        defineTool({
            name: 'patch',
            title: 'Fill an opening',
            description: 'Fill a closed loop of edges with a face (e.g. after erasing a face, or across a loop of drawn curves).',
            input: z.object({ model: existingModel, edgeIds: z.array(id).min(1) }),
            run: ({ model, edgeIds }) => runVerb(session, 'Patch', model, false, (ctx) => patch(ctx, { edgeIds })),
        }),
        defineTool({
            name: 'erase',
            title: 'Erase',
            description: 'Erase faces, edges or vertices. Erasing a face of a solid leaves an opening; erasing an edge between '
                + 'two coplanar faces merges them.',
            input: z.object({ model: existingModel, ids: z.array(id).min(1) }),
            run: ({ model, ids }) => runVerb(session, 'Erase', model, false, (ctx) => erase(ctx, { entityIds: ids })),
        }),
        defineTool({
            name: 'combine',
            title: 'Boolean',
            description: 'Unite, subtract or intersect two models: `model` becomes the result and `other` stays as it was, '
                + 'as with the kernel\'s own verbs (keepOther: false removes it). To cut a hole, make the cutter in its own model '
                + '(e.g. make_cylinder with model "cutter") and subtract it.',
            input: z.object({
                op: z.enum(['unite', 'subtract', 'intersect']),
                model: existingModel.describe('The model that becomes the result.'),
                other: z.string().min(1).describe('The other model.'),
                keepOther: z.boolean().default(true).describe('Keep the other model after the Boolean (default true).'),
            }),
            run: async ({ op, model, other, keepOther }) => {
                const missing = needModel(scene, model) ?? needModel(scene, other);
                if (missing) return missing;
                if (model === other) return errorResult('A model cannot be combined with itself.', { code: 'same-operand' });
                const verb = op === 'unite' ? unite : op === 'subtract' ? subtract : intersect;
                const label = op === 'unite' ? 'Unite' : op === 'subtract' ? 'Subtract' : 'Intersect';
                const r = await scene.step(label, [model, other], async () => {
                    const result = await verb(entryOf(scene, model)!.ctx, { other: entryOf(scene, other)!.mesh });
                    if (result.ok && !keepOther) scene.remove(other);
                    return { changed: result.ok, result };
                });
                if (!r.ok) return refusal(label, r);
                return okResult(`${label}: done; "${model}" is the result${keepOther ? '' : `, "${other}" is used up`}.`, {
                    engine: (r.value as { engine?: string } | undefined)?.engine,
                    model: modelSummary(scene, model),
                });
            },
        }),
        defineTool({
            name: 'transform_model',
            title: 'Move, turn or copy a model',
            description: 'Move a whole model rigidly: rotate about `about`, then translate. With `copyTo`, the moved copy is a new '
                + 'model and the original stays (for repeating elements: columns, fins, panels).',
            input: z.object({
                model: existingModel,
                translate: vec3.optional(),
                rotate: rotateParam.optional(),
                about: vec3.optional().describe('The point the rotation turns about. Default the origin.'),
                copyTo: z.string().regex(MODEL_NAME).optional().describe('Make the result a new model with this name.'),
            }),
            run: async ({ model, translate, rotate, about, copyTo }) => {
                const missing = needModel(scene, model);
                if (missing) return missing;
                const m = placement({ translate, rotate, about });
                if (!copyTo) return runVerb(session, 'Move model', model, false, (ctx) => move(ctx, { matrix: matrixOf(m) }));
                if (scene.has(copyTo)) return errorResult(`There is already a model "${copyTo}".`, { code: 'model-exists' });
                const copied = loadMesh(saveMesh(entryOf(scene, model)!.mesh), { tolerances: 'keep' });
                if (!copied.ok) return errorResult(`Could not copy: ${copied.error.message}`, { code: 'failed' });
                const r = await scene.step('Copy model', [copyTo], async () => {
                    const made = adoptMesh(scene, copyTo, copied.mesh);
                    const result = await move(made.ctx, { matrix: matrixOf(m) });
                    return { changed: result.ok, result };
                });
                if (!r.ok) return refusal('Copy model', r);
                return okResult(`Copied "${model}" to "${copyTo}".`, { model: modelSummary(scene, copyTo) });
            },
        }),
        defineTool({
            name: 'transform_entities',
            title: 'Move, turn or scale parts of a model',
            description: 'Move, rotate or scale faces, edges or vertices of a model; the faces around them stretch to follow (a '
                + 'flat face that would bend becomes a ruled, twisted face). E.g. move the top face of a box sideways to make it lean, '
                + 'or scale it about its center to taper it.',
            input: z.object({
                model: existingModel,
                ids: z.array(id).min(1),
                translate: vec3.optional(),
                rotate: rotateParam.optional(),
                scale: z.union([z.number().positive(), z.tuple([z.number().positive(), z.number().positive(), z.number().positive()])]).optional(),
                about: vec3.optional().describe('The point rotation and scale are about. Default the origin.'),
                bend: z.enum(['twist', 'flat', 'fold']).default('twist').describe('What a flat face that would bend does: twist (ruled), flat (neighbors re-solve), fold (creased).'),
            }),
            run: ({ model, ids, translate, rotate, scale, about, bend }) => {
                const s: Vec3 | undefined = scale === undefined ? undefined : typeof scale === 'number' ? [scale, scale, scale] : scale;
                const m = placement({ translate, rotate, scale: s, about });
                return runVerb(session, 'Transform', model, false, (ctx) => transformEntities(ctx, { entityIds: ids, matrix: matrixOf(m) }, { bend }));
            },
        }),
        defineTool({
            name: 'mark_crease',
            title: 'Mark creases',
            description: 'Mark edges between faces as mountain or valley folds (with an optional fold angle), or clear them (none).',
            input: z.object({
                model: existingModel,
                edgeIds: z.array(id).min(1),
                kind: z.enum(['mountain', 'valley', 'none']),
                degrees: z.number().optional(),
            }),
            run: ({ model, edgeIds, kind, degrees }) => runVerb(session, 'Mark crease', model, false, (ctx) => markCrease(ctx, { edgeIds, kind, ...(degrees !== undefined ? { degrees } : {}) })),
        }),
        defineTool({
            name: 'fold',
            title: 'Fold',
            description: 'Fold a sheet along its creases: the faces turn about the crease edges, the ground face stays put. Give '
                + 'angles per crease, or follow the marked crease angles.',
            input: z.object({
                model: existingModel,
                faceIds: z.array(id).min(1).describe('The faces of the sheet to fold.'),
                groundFaceId: id.optional().describe('The face that stays put.'),
                angles: z.array(z.object({ edgeId: id, degrees: z.number() })).optional(),
                followMarks: z.boolean().optional().describe('Fold every marked crease to its marked angle.'),
                progress: z.number().min(0).max(1).optional().describe('How far through the fold, 0 to 1. Default 1.'),
            }),
            // Following the marks needs a progress to fold to: all the way, unless asked otherwise.
            run: ({ model, followMarks, ...params }) => runVerb(session, 'Fold', model, false, (ctx) => fold(ctx, {
                ...params, ...(params.progress === undefined && !params.angles ? { progress: 1 } : {}),
            }, { followMarks })),
        }),
        defineTool({
            name: 'delete_model',
            title: 'Delete a model',
            description: 'Remove a whole model. Undo brings it back.',
            input: z.object({ model: z.string().min(1) }),
            destructive: true,
            run: async ({ model }) => {
                const missing = needModel(scene, model);
                if (missing) return missing;
                await scene.step('Delete model', [model], async () => {
                    scene.remove(model);
                    return { changed: true, result: undefined };
                });
                return okResult(`Deleted "${model}".`);
            },
        }),
        defineTool({
            name: 'undo',
            title: 'Undo',
            description: 'Take back the last edit.',
            input: z.object({}),
            run: async () => {
                const label = scene.undo();
                return label ? okResult(`Undid ${label}.`, { canUndo: scene.canUndo(), canRedo: scene.canRedo() }) : errorResult('Nothing to undo.', { code: 'nothing-to-undo' });
            },
        }),
        defineTool({
            name: 'redo',
            title: 'Redo',
            description: 'Put back the last edit undo took back.',
            input: z.object({}),
            run: async () => {
                const label = scene.redo();
                return label ? okResult(`Redid ${label}.`, { canUndo: scene.canUndo(), canRedo: scene.canRedo() }) : errorResult('Nothing to redo.', { code: 'nothing-to-redo' });
            },
        }),
        defineTool({
            name: 'set_units',
            title: 'Set units',
            description: "Say what the scene's numbers mean (millimeters, meters, inches, …). It moves nothing; exports and the "
                + 'paper pattern read lengths in these units. Default meters.',
            input: z.object({ units: z.enum(UNITS) }),
            run: async ({ units }) => {
                if (scene.units === units) return okResult(`Units are already ${units}.`);
                await scene.setUnits(units as Units);
                return okResult(`Units are ${units}.`);
            },
        }),
        defineTool({
            name: 'save',
            title: 'Save',
            description: 'Write the scene to its file. Nothing reaches the file until you save.',
            input: z.object({}),
            run: async () => {
                await session.save();
                return okResult(`Saved ${session.path}.`, { file: session.path });
            },
        }),
    ];

    return [...reads, ...edits, ...exportsTools];
}

/** The exports: they read the scene, so a read-only session has them too. */
function buildExportTools(session: Session): ToolDefinition[] {
    const scene = sceneOf(session);
    return [
        defineTool({
            name: 'export_scene',
            title: 'Export',
            description: 'Write the scene as STEP (exact surfaces, for CAD and fabrication), STL (for 3D printing) or OBJ (for '
                + "viewers and rendering). The file goes beside the scene's file unless `path` names one inside its folder.",
            input: z.object({
                format: z.enum(['step', 'stl', 'obj']),
                models: z.array(z.string()).optional().describe('Only these models. Default all.'),
                path: z.string().optional().describe("A file name or path relative to the scene's folder."),
            }),
            readOnly: true,
            run: async ({ format, models, path }) => {
                const chosen = entriesOf(scene).filter((b) => !models || models.includes(b.name)).filter((b) => kernelQuery(b.mesh).counts().faceCount > 0);
                if (chosen.length === 0) return errorResult('There are no faces to export.', { code: 'empty' });
                if (format === 'step') {
                    const name = session.path.replace(/^.*[\\/]/, '').replace(/\.json$/i, '');
                    const out = exportStep(chosen, scene.units, name);
                    const file = await session.writeExport(path, 'step', out.text);
                    return okResult(`Wrote ${file}.`, { file, summary: out.summary as Record<string, unknown> });
                }
                const file = await session.writeExport(path, format, format === 'stl' ? exportStl(chosen, scene.units) : exportObj(chosen));
                return okResult(`Wrote ${file}.`, { file });
            },
        }),
        defineTool({
            name: 'export_paper_pattern',
            title: 'Paper pattern',
            description: 'Lay a model flat for cutting from sheet: every face unfolded, seams numbered, glue flaps added, parts laid '
                + 'out on pages at a standard scale, as a PDF (or one SVG per page); the answer gives each piece\'s flat size in scene units. '
                + 'Faces that would have to stretch are listed as refused. For a sheet thickened to stock (offset wall or push), pass '
                + 'only the faces of one side in faceIds: that is the blank to cut, without the edge strips.',
            input: z.object({
                model: existingModel,
                faceIds: z.array(id).optional().describe('Only these faces. Default every face.'),
                format: z.enum(['pdf', 'svg']).default('pdf'),
                paper: z.enum(['A4', 'A3', 'A2', 'A1', 'A0', 'A5', 'Letter', 'Legal', 'Tabloid']).default('A4'),
                ratio: z.number().positive().optional().describe('Model to paper: 1 is full size, 0.02 is 1:50. Default: the largest standard scale that fits.'),
                path: z.string().optional(),
            }),
            readOnly: true,
            run: async ({ model, faceIds, format, paper, ratio, path }) => {
                const missing = needModel(scene, model);
                if (missing) return missing;
                const out = await exportPaper(entryOf(scene, model)!, scene.units, { faceIds, format, paper, ratio });
                const files: string[] = [];
                if (out.pdf !== undefined) {
                    files.push(await session.writeExport(path, `${model.replace(/\s+/g, '-')}.pattern.pdf`, latin1(out.pdf)));
                } else {
                    for (const [i, svg] of (out.svgPages ?? []).entries()) {
                        files.push(await session.writeExport(
                            path ? path.replace(/(\.svg)?$/i, `-${i + 1}.svg`) : undefined, `${model.replace(/\s+/g, '-')}.pattern-${i + 1}.svg`, svg,
                        ));
                    }
                }
                return okResult(`Wrote ${files.length} file(s): ${out.parts} part(s) on ${out.pages} page(s) at 1:${round(1 / out.ratio)}.`, {
                    files, parts: out.parts, pieces: out.pieces, pages: out.pages, ratio: round(out.ratio), refused: out.refused,
                });
            },
        }),
    ];
}
