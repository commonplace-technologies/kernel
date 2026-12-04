/**
 * The tools an agent builds a model with: the kernel's verbs, a few
 * conveniences over them (a box, a cylinder, moving a body), reads that
 * answer "which face is the top?", a picture of the model, and exports.
 *
 * Every edit is one kernel verb run with the postcondition gate on, so it
 * either commits a valid model or returns the kernel's refusal (a code and
 * a sentence) and leaves the model as it was. Each edit answers with the
 * ids it made and removed, so the agent can name what it just made.
 */
import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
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
import { bodySummary, boundsOf, facesOf, facesOfRaw, round, roundFace, roundV, type FaceInfo } from './read';
import { BODY_NAME, UNITS, type Model, type Units } from './model';
import { defineTool, errorResult, okResult, type ToolDefinition, type ToolResult } from './protocol';
import { VIEWS, renderPng, type Vec3, type ViewName } from './render';

/** What the tools work on: the open model, where it is saved, and whether it may change. */
export interface Session {
    model: Model;
    /** The model file. Exports go beside it unless given a path inside its folder. */
    path: string;
    editable: boolean;
    /** Write the model to `path`. */
    save: () => Promise<void>;
}

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const point = (what: string) => vec3.describe(`${what}, as [x, y, z] in model units (Z is up).`);
const id = z.string().min(1);
const bodyName = z.string().regex(BODY_NAME).default('main')
    .describe('The body to work on. Default "main". Drawing into a body that does not exist makes it.');
const existingBody = z.string().min(1).default('main').describe('The body to work on. Default "main".');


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

function needBody(model: Model, name: string): ToolResult | null {
    if (model.has(name)) return null;
    const names = model.list().map((b) => b.name);
    return errorResult(`There is no body "${name}". Bodies: ${names.length > 0 ? names.join(', ') : 'none yet'}.`, { code: 'unknown-body' });
}

/**
 * Run one verb on one body as one step of the history. `make`: the body may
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
    if (!make) {
        const missing = needBody(session.model, name);
        if (missing) return missing;
    }
    const r = await session.model.step(label, [name], async () => {
        const body = session.model.ensure(name);
        const result = await verb(body.ctx, body.mesh);
        return { changed: result.ok, result };
    });
    if (!r.ok) return refusal(label, r);
    const body = session.model.get(name)!;
    const ids = idsOf(body.mesh, r);
    const createdFaces = (ids.created as { faces: string[] }).faces;
    const notices = noticesOf(r);
    return okResult(`${label}: done in body "${name}".`, {
        body: name,
        ...ids,
        ...(createdFaces.length > 0 && createdFaces.length <= 24 ? { faces: facesOf(body.mesh, createdFaces) } : {}),
        ...(describe ? describe(r.value, body.mesh) : r.value !== undefined ? { value: r.value } : {}),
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

// --- files -------------------------------------------------------------------

/** A path for an export: inside the model's folder, never outside it. */
function outputPath(session: Session, asked: string | undefined, extension: string): string {
    const folder = dirname(session.path);
    const base = session.path.replace(/\.json$/i, '');
    const path = asked ? resolve(folder, asked) : `${base}.${extension}`;
    const inside = (root: string, p: string) => {
        const rel = relative(root, p);
        return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
    };
    if (!inside(folder, path)) throw new Error(`Exports go in the model's folder (${folder}); ${path} is outside it.`);
    if (path === session.path || path === `${session.path}.saving`) throw new Error('An export cannot replace the model file itself.');
    // Follow links: the folder an export lands in, once resolved on disk, must still be inside the model's folder.
    const realFolder = realpathSync(folder);
    let existing = dirname(path);
    while (!existsSync(existing)) existing = dirname(existing);
    const realParent = realpathSync(existing);
    if (realParent !== realFolder && !inside(realFolder, realParent)) throw new Error(`${path} leads outside the model's folder through a link.`);
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error(`${path} is a link; exports do not write through links.`);
    mkdirSync(dirname(path), { recursive: true });
    return path;
}

// --- the tools ---------------------------------------------------------------

export function buildTools(session: Session): ToolDefinition[] {
    const { model } = session;
    const reads: ToolDefinition[] = [
        defineTool({
            name: 'model_summary',
            title: 'Model summary',
            description: 'The bodies in the model, each with its face, edge and vertex counts, whether it is a closed solid, its volume, '
                + 'surface area and bounding box; the units; the undo history. Start here.',
            input: z.object({}),
            readOnly: true,
            run: async () => {
                const bodies = model.list().map((b) => bodySummary(model, b.name));
                return okResult(bodies.length === 0 ? 'The model is empty.' : `${bodies.length} body(ies).`, {
                    units: model.units,
                    bodies,
                    unsaved: model.dirty,
                    undo: model.history().slice(0, 10),
                    file: session.path,
                });
            },
        }),
        defineTool({
            name: 'list_faces',
            title: 'List faces',
            description: 'The faces of a body with id, surface kind, flat or not, outward normal (flat faces), area and center. '
                + 'Filter with `facing` (an outward direction, e.g. [0, 0, 1] for faces looking up) and sort by distance from `near`. '
                + 'This is how to find a face id to push, draw on or erase.',
            input: z.object({
                body: existingBody,
                facing: vec3.optional().describe('Only flat faces whose outward normal is within `withinDegrees` of this direction.'),
                withinDegrees: z.number().min(0).max(180).default(10),
                near: vec3.optional().describe('Sort by the distance of each face center from this point, nearest first.'),
                limit: z.number().int().min(1).max(500).default(60),
            }),
            readOnly: true,
            run: async ({ body, facing, withinDegrees, near, limit }) => {
                const missing = needBody(model, body);
                if (missing) return missing;
                let faces = facesOfRaw(model.get(body)!.mesh);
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
                return okResult(`${total} face(s)${total > limit ? `, first ${limit} shown` : ''}.`, { body, total, faces: faces.slice(0, limit).map(roundFace) });
            },
        }),
        defineTool({
            name: 'list_edges',
            title: 'List edges',
            description: 'The edges of a body, or of one face: id, curve kind, start and end points, length, and whether it is a wire '
                + '(no face on either side, as a path or rail is). Use it to find edge ids for sweep paths, loft rails, skin, fillet and creases.',
            input: z.object({
                body: existingBody,
                faceId: id.optional().describe('Only the edges around this face (its holes too).'),
                wiresOnly: z.boolean().default(false),
                limit: z.number().int().min(1).max(500).default(80),
            }),
            readOnly: true,
            run: async ({ body, faceId, wiresOnly, limit }) => {
                const missing = needBody(model, body);
                if (missing) return missing;
                const q = kernelQuery(model.get(body)!.mesh)!;
                let ids: string[];
                if (faceId) {
                    const f = q.face(faceId);
                    if (!f) return errorResult(`No face ${faceId} in body "${body}".`, { code: 'unknown-face' });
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
                return okResult(`${edges.length} edge(s)${edges.length > limit ? `, first ${limit} shown` : ''}.`, { body, total: edges.length, edges: edges.slice(0, limit) });
            },
        }),
        defineTool({
            name: 'describe',
            title: 'Describe an entity',
            description: 'Everything the kernel reads about one face, edge or vertex: its record and, for a face or edge, its exact '
                + 'surface or curve (plane, cylinder, arc, …).',
            input: z.object({ body: existingBody, id: id.describe('A face, edge (either half-edge) or vertex id.') }),
            readOnly: true,
            run: async ({ body, id: eid }) => {
                const missing = needBody(model, body);
                if (missing) return missing;
                const q = kernelQuery(model.get(body)!.mesh)!;
                const kind = q.kindOf(eid);
                if (kind === 'face') return okResult(`Face ${eid}.`, { kind, record: q.face(eid), surface: q.faceSurface(eid), geometry: facesOf(model.get(body)!.mesh, [eid])[0] });
                if (kind === 'edge') return okResult(`Edge ${eid}.`, { kind, record: q.edge(eid), curve: q.edgeCurve(eid), length: q.edgeLength(eid) });
                if (kind === 'vertex') return okResult(`Vertex ${eid}.`, { kind, record: q.vertex(eid) });
                return errorResult(`No entity ${eid} in body "${body}".`, { code: 'unknown-id' });
            },
        }),
        defineTool({
            name: 'pick',
            title: 'Pick along a ray',
            description: 'The first face a ray meets, with the point it meets it at: e.g. from [x, y, 100] looking [0, 0, -1] '
                + 'finds the face on top at (x, y).',
            input: z.object({
                body: existingBody,
                from: point('Where the ray starts'),
                direction: vec3.describe('The direction it looks, [x, y, z].'),
            }),
            readOnly: true,
            run: async ({ body, from, direction }) => {
                const missing = needBody(model, body);
                if (missing) return missing;
                const mesh = model.get(body)!.mesh;
                const hit = kernelQuery(mesh)!.pickFace(from, direction);
                if (!hit) return okResult('The ray meets no face.', { hit: null });
                return okResult(`The ray meets face ${hit.faceId}.`, { hit: { faceId: hit.faceId, point: roundV(hit.point), distance: round(hit.distance) }, face: facesOf(mesh, [hit.faceId])[0] });
            },
        }),
        defineTool({
            name: 'measure',
            title: 'Measure and check',
            description: "A body's volume, surface area, center of mass and bounds, and the kernel validator's verdict (problems, if any).",
            input: z.object({ body: existingBody }),
            readOnly: true,
            run: async ({ body }) => {
                const missing = needBody(model, body);
                if (missing) return missing;
                const mesh = model.get(body)!.mesh;
                const mass = computeMassProperties(mesh);
                const check = validate(mesh, { expectClosed: mass.closed });
                return okResult(`Body "${body}": ${mass.closed ? `closed solid, volume ${round(mass.volume)}` : 'open (a sheet or wires)'}, `
                    + `${check.ok ? 'valid' : `${check.problems.length} validator problem(s)`}.`, {
                    closed: mass.closed,
                    volume: mass.closed ? round(mass.volume) : null,
                    area: round(mass.area),
                    centroid: mass.closed ? roundV(mass.centroid) : roundV(mass.areaCentroid),
                    shells: mass.shells.length,
                    bounds: boundsOf(mesh),
                    valid: check.ok,
                    problems: check.problems.slice(0, 10).map((p) => p.message),
                    units: model.units,
                });
            },
        }),
        defineTool({
            name: 'view',
            title: 'Look at the model',
            description: 'A picture of the model (PNG): faces shaded, edges drawn, each body its own color. Look after each few edits '
                + 'to check the shape is what you meant.',
            input: z.object({
                view: z.enum(Object.keys(VIEWS) as [ViewName, ...ViewName[]]).default('iso')
                    .describe('iso looks from the front right, above; top looks down; front looks along +Y.'),
                direction: vec3.optional().describe('Instead of `view`: the direction the camera looks along.'),
                bodies: z.array(z.string()).optional().describe('Only these bodies. Default all.'),
                size: z.number().int().min(128).max(1600).default(640),
            }),
            readOnly: true,
            run: async ({ view, direction, bodies, size }) => {
                const chosen = model.list().filter((b) => !bodies || bodies.includes(b.name));
                const png = renderPng(chosen, { direction: direction ?? [...VIEWS[view]] as Vec3, size });
                if (!png) return okResult('There is nothing to draw yet.');
                const colors = ['tan', 'blue', 'red', 'green', 'violet', 'yellow'];
                const legend = chosen.map((b, i) => `${b.name}: ${colors[i % colors.length]}`).join(', ');
                return {
                    content: [
                        { type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png' },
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
                + 'make it and then turn it with transform_body.',
            input: z.object({
                body: bodyName,
                corner: point('The corner with the smallest x, y and z'),
                size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]).describe('[width along x, depth along y, height along z].'),
            }),
            run: ({ body, corner: c, size: [w, d, h] }) => runVerb(session, 'Box', body, true, (ctx) => draw.cuboid(ctx, {
                base: { shape: 'rectangle', corners: [c, [c[0] + w, c[1], c[2]], [c[0] + w, c[1] + d, c[2]], [c[0], c[1] + d, c[2]]] },
                height: h,
            })),
        }),
        defineTool({
            name: 'make_cylinder',
            title: 'Make a cylinder',
            description: 'A closed cylinder (or a wedge of one) from the center of its base, radius, height and axis.',
            input: z.object({
                body: bodyName,
                center: point('The center of the base'),
                radius: z.number().positive(),
                height: z.number().positive(),
                axis: vec3.default([0, 0, 1]).describe('The direction the cylinder rises along. Default up, [0, 0, 1].'),
                sweepDegrees: z.number().gt(0).max(360).default(360).describe('Less than 360 makes a wedge.'),
            }),
            run: ({ body, center, radius, height, axis, sweepDegrees }) => {
                const l = Math.hypot(...axis);
                if (l < 1e-12) return Promise.resolve(errorResult('The axis has no length.', { code: 'invalid-input' }));
                const n: Vec3 = [axis[0] / l, axis[1] / l, axis[2] / l];
                const helper: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
                // A direction square to the axis, for the rim point.
                let u: Vec3 = [helper[1] * n[2] - helper[2] * n[1], helper[2] * n[0] - helper[0] * n[2], helper[0] * n[1] - helper[1] * n[0]];
                const ul = Math.hypot(...u);
                u = [u[0] / ul, u[1] / ul, u[2] / ul];
                const rim: Vec3 = [center[0] + radius * u[0], center[1] + radius * u[1], center[2] + radius * u[2]];
                return runVerb(session, 'Cylinder', body, true, (ctx) => draw.cuboid(ctx, {
                    base: { shape: 'sector', center, rim, normal: n, sweep: (sweepDegrees * Math.PI) / 180 },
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
                body: bodyName,
                points: z.array(vec3).min(2).describe('The points in order, [x, y, z] in model units.'),
                closed: z.boolean().default(false).describe('Join the last point back to the first (at least three points).'),
                onFaceId: id.optional().describe('A curved face to draw on (a cylinder wall, a ruled face); the points must lie on it.'),
            }),
            run: ({ body, points, closed, onFaceId }) => runVerb(session, 'Line', body, true, (ctx) => draw.line(ctx, {
                points, closed, ...(onFaceId ? { surfaceHostFaceId: onFaceId } : {}),
            }), (value) => ({ vertexIds: (value as { vertexIds?: string[] } | undefined)?.vertexIds })),
        }),
        defineTool({
            name: 'draw_rectangle',
            title: 'Draw a rectangle',
            description: 'A rectangular face from its four corners in order (its sides must meet at right angles). Drawn on a '
                + 'face, it divides that face: then push the new face with offset.',
            input: z.object({ body: bodyName, corners: z.tuple([vec3, vec3, vec3, vec3]).describe('The corners in order around it.') }),
            run: ({ body, corners }) => runVerb(session, 'Rectangle', body, true, (ctx) => draw.rectangle(ctx, { corners })),
        }),
        defineTool({
            name: 'draw_circle',
            title: 'Draw a circle',
            description: 'A circular face. With `onFaceId` it is drawn on that face (flat or a curved wall) and divides it, '
                + 'ready to push into a hole or a boss.',
            input: z.object({
                body: bodyName,
                center: point('The center'),
                radius: z.number().positive(),
                normal: vec3.default([0, 0, 1]).describe("The circle's plane normal. Ignored on a face, which gives the plane."),
                onFaceId: id.optional().describe('A face to draw on: the center must lie on it.'),
            }),
            run: ({ body, center, radius, normal, onFaceId }) => runVerb(session, 'Circle', body, true, (ctx) => draw.circle(ctx, {
                center, radius, ...(onFaceId ? { hostFaceId: onFaceId } : { normal }),
            })),
        }),
        defineTool({
            name: 'draw_arc',
            title: 'Draw an arc',
            description: 'A circular arc through three points: a wire, for paths, rails and profiles.',
            input: z.object({ body: bodyName, start: point('The start'), through: point('A point between the ends'), end: point('The end') }),
            run: ({ body, start, through, end }) => runVerb(session, 'Arc', body, true, (ctx) => draw.arc(ctx, { start, through, end })),
        }),
        defineTool({
            name: 'draw_curve',
            title: 'Draw a curve',
            description: 'A cubic Bézier curve, from four control points or four points it passes through: a wire, for rails and paths.',
            input: z.object({ body: bodyName, ...curveInput }),
            run: ({ body, ...input }) => {
                const controls = controlsOf(input);
                if (!controls) return Promise.resolve(errorResult('Give controls or through, one of them.', { code: 'invalid-input' }));
                return runVerb(session, 'Curve', body, true, (ctx) => draw.curve(ctx, { controls }));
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
                body: existingBody,
                mode: z.enum(['push', 'move', 'wall', 'inset', 'chain', 'group', 'ladder']).default('push'),
                faceIds: z.array(id).optional().describe('push and inset: exactly one face; move and wall: one or more.'),
                edgeIds: z.array(id).optional().describe('chain: the chain; group: loose edges; ladder: one edge.'),
                vertexIds: z.array(id).optional().describe('group: loose vertices; ladder: one vertex.'),
                distance: z.number().optional().describe('push, move, wall, inset, chain: how far, in model units.'),
                vector: vec3.optional().describe('group and ladder: the offset vector.'),
                shear: vec3.optional().describe('push only: also slide the moved face by this vector in its plane, so the walls lean.'),
                toward: vec3.optional().describe('chain only: a point on the side to offset to.'),
            }),
            run: ({ body, ...params }) => runVerb(session, `Offset (${params.mode})`, body, false, (ctx) => offset(ctx, params)),
        }),
        defineTool({
            name: 'revolve',
            title: 'Revolve',
            description: 'Turn a profile about an axis: a closed profile face makes a solid of revolution (a ring, a vase, a column '
                + 'base); an open chain of wires makes a shell (a dome). The profile must lie on one side of the axis.',
            input: z.object({
                body: existingBody,
                profileFaceId: id.optional().describe('A face to revolve (give this or wireEdgeIds).'),
                wireEdgeIds: z.array(id).optional().describe('The edges of an open chain of wires to revolve.'),
                axisFrom: point('A point on the axis'),
                axisTo: point('A second point on the axis'),
                degrees: z.number().gt(0).max(360).default(360),
            }),
            run: ({ body, profileFaceId, wireEdgeIds, axisFrom, axisTo, degrees }) => {
                if (!profileFaceId === !wireEdgeIds) return Promise.resolve(errorResult('Give profileFaceId or wireEdgeIds, one of them.', { code: 'invalid-input' }));
                const profile = profileFaceId ? { kind: 'face' as const, faceId: profileFaceId } : { kind: 'wire' as const, edgeIds: wireEdgeIds! };
                return runVerb(session, 'Revolve', body, false, (ctx) => revolve(ctx, { profile, axis: { from: axisFrom, to: axisTo }, degrees }));
            },
        }),
        defineTool({
            name: 'loft',
            title: 'Loft',
            description: 'A solid from one profile face to one or more others, in order (a tapering tower, a transition). '
                + 'The target faces are consumed; the source stays as the bottom.',
            input: z.object({
                body: existingBody,
                sourceFaceId: id,
                targetFaceIds: z.array(id).min(1),
                railEdgeIds: z.array(id).optional().describe('Guide rails: loose edges from a source corner to the matching last-target corner.'),
            }),
            run: ({ body, sourceFaceId, targetFaceIds, railEdgeIds }) => runVerb(session, 'Loft', body, false, (ctx) => loft(ctx, {
                sourceFaceId, targetFaceIds, ...(railEdgeIds ? { railEdgeIds } : {}),
            })),
        }),
        defineTool({
            name: 'sweep',
            title: 'Sweep along a path',
            description: 'Sweep a profile face along a path of wires (draw the path with draw_line, draw_arc or draw_curve): a '
                + 'handrail, a molding, a pipe. The path is consumed.',
            input: z.object({
                body: existingBody,
                profileFaceId: id,
                pathEdgeIds: z.array(id).min(1).describe("The path's edges, any order."),
                orientation: z.enum(['follow', 'keep']).default('follow').describe('follow turns the profile with the path; keep does not.'),
            }),
            run: ({ body, ...params }) => runVerb(session, 'Sweep', body, false, (ctx) => sweep(ctx, params)),
        }),
        defineTool({
            name: 'skin',
            title: 'Skin between two edges',
            description: 'The ruled face between two edges (rails): a paper surface, made of straight lines from one rail to the '
                + 'other. Two curves drawn with draw_curve make a curved sheet.',
            input: z.object({ body: existingBody, railA: id.describe('The first edge.'), railB: id.describe('The second edge.') }),
            run: ({ body, railA, railB }) => runVerb(session, 'Skin', body, false, (ctx) => skin(ctx, { railAId: railA, railBId: railB })),
        }),
        defineTool({
            name: 'develop',
            title: 'Make a paper surface',
            description: 'A developable sheet (bends from flat stock without stretching) from a cubic rail and a ruling family: '
                + 'cylindrical (the rail moved by `offset` is the other edge) or conic (the rail scaled about `apex`). Thicken it '
                + 'with offset mode wall or push; lay it flat with export_paper_pattern.',
            input: z.object({
                body: bodyName,
                rail: z.tuple([vec3, vec3, vec3, vec3]).optional().describe("The rail's four Bézier control points."),
                railThrough: z.tuple([vec3, vec3, vec3, vec3]).optional().describe('Instead of rail: four points the rail passes through, its ends first and last.'),
                family: z.discriminatedUnion('kind', [
                    z.object({ kind: z.literal('cylindrical'), offset: vec3.describe('The ruling vector: the far edge is the rail moved by it.') }),
                    z.object({ kind: z.literal('conic'), apex: vec3, scale: z.number().describe('Scale about the apex taking the rail to its partner; not 0 or 1.') }),
                ]),
            }),
            run: ({ body, rail, railThrough, family }) => {
                const controls = controlsOf({ controls: rail, through: railThrough });
                if (!controls) return Promise.resolve(errorResult('Give rail or railThrough, one of them.', { code: 'invalid-input' }));
                return runVerb(session, 'Develop', body, true, (ctx) => develop(ctx, { rail: controls, family }));
            },
        }),
        defineTool({
            name: 'fillet',
            title: 'Round an edge',
            description: 'Round a straight edge between two flat faces of a solid (edgeId), or the corner between two straight '
                + 'lines (firstEdgeId and secondEdgeId), at a radius.',
            input: z.object({
                body: existingBody,
                edgeId: id.optional(),
                firstEdgeId: id.optional(),
                secondEdgeId: id.optional(),
                radius: z.number().positive(),
            }),
            run: ({ body, edgeId, firstEdgeId, secondEdgeId, radius }) => {
                if (edgeId) return runVerb(session, 'Fillet', body, false, (ctx) => fillet(ctx, { edgeId, radius }));
                if (firstEdgeId && secondEdgeId) return runVerb(session, 'Fillet', body, false, (ctx) => fillet(ctx, { firstEdgeId, secondEdgeId, radius }));
                return Promise.resolve(errorResult('Give edgeId, or firstEdgeId and secondEdgeId.', { code: 'invalid-input' }));
            },
        }),
        defineTool({
            name: 'patch',
            title: 'Fill an opening',
            description: 'Fill a closed loop of edges with a face (e.g. after erasing a face, or across a loop of drawn curves).',
            input: z.object({ body: existingBody, edgeIds: z.array(id).min(1) }),
            run: ({ body, edgeIds }) => runVerb(session, 'Patch', body, false, (ctx) => patch(ctx, { edgeIds })),
        }),
        defineTool({
            name: 'erase',
            title: 'Erase',
            description: 'Erase faces, edges or vertices. Erasing a face of a solid leaves an opening; erasing an edge between '
                + 'two coplanar faces merges them.',
            input: z.object({ body: existingBody, ids: z.array(id).min(1) }),
            run: ({ body, ids }) => runVerb(session, 'Erase', body, false, (ctx) => erase(ctx, { ids })),
        }),
        defineTool({
            name: 'combine',
            title: 'Boolean',
            description: 'Unite, subtract or intersect two bodies: `body` becomes the result and `other` is used up (unless '
                + 'keepOther). To cut a hole, make the cutter in its own body (e.g. make_cylinder with body "cutter") and subtract it.',
            input: z.object({
                op: z.enum(['unite', 'subtract', 'intersect']),
                body: existingBody.describe('The body that becomes the result.'),
                other: z.string().min(1).describe('The other body.'),
                keepOther: z.boolean().default(false),
            }),
            run: async ({ op, body, other, keepOther }) => {
                const missing = needBody(model, body) ?? needBody(model, other);
                if (missing) return missing;
                if (body === other) return errorResult('A body cannot be combined with itself.', { code: 'same-operand' });
                const verb = op === 'unite' ? unite : op === 'subtract' ? subtract : intersect;
                const label = op === 'unite' ? 'Unite' : op === 'subtract' ? 'Subtract' : 'Intersect';
                const r = await model.step(label, [body, other], async () => {
                    const result = await verb(model.get(body)!.ctx, { other: model.get(other)!.mesh });
                    if (result.ok && !keepOther) model.remove(other);
                    return { changed: result.ok, result };
                });
                if (!r.ok) return refusal(label, r);
                return okResult(`${label}: done; "${body}" is the result${keepOther ? '' : `, "${other}" is used up`}.`, {
                    engine: (r.value as { engine?: string } | undefined)?.engine,
                    body: bodySummary(model, body),
                });
            },
        }),
        defineTool({
            name: 'transform_body',
            title: 'Move, turn or copy a body',
            description: 'Move a whole body rigidly: rotate about `about`, then translate. With `copyTo`, the moved copy is a new '
                + 'body and the original stays (for repeating elements: columns, fins, panels).',
            input: z.object({
                body: existingBody,
                translate: vec3.optional(),
                rotate: rotateParam.optional(),
                about: vec3.optional().describe('The point the rotation turns about. Default the origin.'),
                copyTo: z.string().regex(BODY_NAME).optional().describe('Make the result a new body with this name.'),
            }),
            run: async ({ body, translate, rotate, about, copyTo }) => {
                const missing = needBody(model, body);
                if (missing) return missing;
                const m = placement({ translate, rotate, about });
                if (!copyTo) return runVerb(session, 'Move body', body, false, (ctx) => move(ctx, { matrix: matrixOf(m) }));
                if (model.has(copyTo)) return errorResult(`There is already a body "${copyTo}".`, { code: 'body-exists' });
                const copied = loadMesh(saveMesh(model.get(body)!.mesh));
                if (!copied.ok) return errorResult(`Could not copy: ${copied.error.message}`, { code: 'failed' });
                const r = await model.step('Copy body', [copyTo], async () => {
                    const made = model.adopt(copyTo, copied.mesh);
                    const result = await move(made.ctx, { matrix: matrixOf(m) });
                    return { changed: result.ok, result };
                });
                if (!r.ok) return refusal('Copy body', r);
                return okResult(`Copied "${body}" to "${copyTo}".`, { body: bodySummary(model, copyTo) });
            },
        }),
        defineTool({
            name: 'transform_entities',
            title: 'Move, turn or scale parts of a body',
            description: 'Move, rotate or scale faces, edges or vertices of a body; the faces around them stretch to follow (a '
                + 'flat face that would bend becomes a ruled, twisted face). E.g. move the top face of a box sideways to make it lean, '
                + 'or scale it about its center to taper it.',
            input: z.object({
                body: existingBody,
                ids: z.array(id).min(1),
                translate: vec3.optional(),
                rotate: rotateParam.optional(),
                scale: z.union([z.number().positive(), z.tuple([z.number().positive(), z.number().positive(), z.number().positive()])]).optional(),
                about: vec3.optional().describe('The point rotation and scale are about. Default the origin.'),
                bend: z.enum(['twist', 'flat', 'fold']).default('twist').describe('What a flat face that would bend does: twist (ruled), flat (neighbors re-solve), fold (creased).'),
            }),
            run: ({ body, ids, translate, rotate, scale, about, bend }) => {
                const s: Vec3 | undefined = scale === undefined ? undefined : typeof scale === 'number' ? [scale, scale, scale] : scale;
                const m = placement({ translate, rotate, scale: s, about });
                return runVerb(session, 'Transform', body, false, (ctx) => transformEntities(ctx, { ids, matrix: matrixOf(m), options: { bend } }));
            },
        }),
        defineTool({
            name: 'mark_crease',
            title: 'Mark creases',
            description: 'Mark edges between faces as mountain or valley folds (with an optional fold angle), or clear them (none).',
            input: z.object({
                body: existingBody,
                edgeIds: z.array(id).min(1),
                kind: z.enum(['mountain', 'valley', 'none']),
                degrees: z.number().optional(),
            }),
            run: ({ body, edgeIds, kind, degrees }) => runVerb(session, 'Mark crease', body, false, (ctx) => markCrease(ctx, { edgeIds, kind, ...(degrees !== undefined ? { degrees } : {}) })),
        }),
        defineTool({
            name: 'fold',
            title: 'Fold',
            description: 'Fold a sheet along its creases: the faces turn about the crease edges, the ground face stays put. Give '
                + 'angles per crease, or follow the marked crease angles.',
            input: z.object({
                body: existingBody,
                faceIds: z.array(id).min(1).describe('The faces of the sheet to fold.'),
                groundFaceId: id.optional().describe('The face that stays put.'),
                angles: z.array(z.object({ edgeId: id, degrees: z.number() })).optional(),
                followMarks: z.boolean().optional().describe('Fold every marked crease to its marked angle.'),
                progress: z.number().min(0).max(1).optional().describe('How far through the fold, 0 to 1. Default 1.'),
            }),
            // Following the marks needs a progress to fold to: all the way, unless asked otherwise.
            run: ({ body, ...params }) => runVerb(session, 'Fold', body, false, (ctx) => fold(ctx, {
                ...params, ...(params.progress === undefined && !params.angles ? { progress: 1 } : {}),
            })),
        }),
        defineTool({
            name: 'delete_body',
            title: 'Delete a body',
            description: 'Remove a whole body. Undo brings it back.',
            input: z.object({ body: z.string().min(1) }),
            destructive: true,
            run: async ({ body }) => {
                const missing = needBody(model, body);
                if (missing) return missing;
                await model.step('Delete body', [body], async () => {
                    model.remove(body);
                    return { changed: true, result: undefined };
                });
                return okResult(`Deleted "${body}".`);
            },
        }),
        defineTool({
            name: 'undo',
            title: 'Undo',
            description: 'Take back the last edit.',
            input: z.object({}),
            run: async () => {
                const label = model.undo();
                return label ? okResult(`Undid ${label}.`, { canUndo: model.canUndo(), canRedo: model.canRedo() }) : errorResult('Nothing to undo.', { code: 'nothing-to-undo' });
            },
        }),
        defineTool({
            name: 'redo',
            title: 'Redo',
            description: 'Put back the last edit undo took back.',
            input: z.object({}),
            run: async () => {
                const label = model.redo();
                return label ? okResult(`Redid ${label}.`, { canUndo: model.canUndo(), canRedo: model.canRedo() }) : errorResult('Nothing to redo.', { code: 'nothing-to-redo' });
            },
        }),
        defineTool({
            name: 'set_units',
            title: 'Set units',
            description: "Say what the model's numbers mean (millimeters, meters, inches, …). It moves nothing; exports and the "
                + 'paper pattern read lengths in these units. Default meters.',
            input: z.object({ units: z.enum(UNITS) }),
            run: async ({ units }) => {
                if (model.units === units) return okResult(`Units are already ${units}.`);
                await model.step('Set units', [], async () => {
                    model.units = units as Units;
                    return { changed: true, result: undefined };
                });
                return okResult(`Units are ${units}.`);
            },
        }),
        defineTool({
            name: 'save',
            title: 'Save',
            description: 'Write the model to its file. Nothing reaches the file until you save.',
            input: z.object({}),
            run: async () => {
                await session.save();
                return okResult(`Saved ${session.path}.`, { file: session.path });
            },
        }),
    ];

    return [...reads, ...edits, ...exportsTools];
}

/** The exports: they read the model, so a read-only session has them too. */
function buildExportTools(session: Session): ToolDefinition[] {
    const { model } = session;
    return [
        defineTool({
            name: 'export_model',
            title: 'Export',
            description: 'Write the model as STEP (exact surfaces, for CAD and fabrication), STL (for 3D printing) or OBJ (for '
                + "viewers and rendering). The file goes beside the model's file unless `path` names one inside its folder.",
            input: z.object({
                format: z.enum(['step', 'stl', 'obj']),
                bodies: z.array(z.string()).optional().describe('Only these bodies. Default all.'),
                path: z.string().optional().describe("A file name or path relative to the model's folder."),
            }),
            readOnly: true,
            run: async ({ format, bodies, path }) => {
                const chosen = model.list().filter((b) => !bodies || bodies.includes(b.name)).filter((b) => b.mesh.faces.size > 0);
                if (chosen.length === 0) return errorResult('There are no faces to export.', { code: 'empty' });
                const file = outputPath(session, path, format === 'step' ? 'step' : format);
                if (format === 'step') {
                    const name = session.path.replace(/^.*[\\/]/, '').replace(/\.json$/i, '');
                    const out = exportStep(chosen, model.units, name);
                    writeFileSync(file, out.text, 'utf-8');
                    return okResult(`Wrote ${file}.`, { file, summary: out.summary as Record<string, unknown> });
                }
                if (format === 'stl') writeFileSync(file, exportStl(chosen));
                else writeFileSync(file, exportObj(chosen), 'utf-8');
                return okResult(`Wrote ${file}.`, { file });
            },
        }),
        defineTool({
            name: 'export_paper_pattern',
            title: 'Paper pattern',
            description: 'Lay a body flat for cutting from sheet: every face unfolded, seams numbered, glue flaps added, parts laid '
                + 'out on pages at a standard scale, as a PDF (or one SVG per page); the answer gives each piece\'s flat size in model units. '
                + 'Faces that would have to stretch are listed as refused. For a sheet thickened to stock (offset wall or push), pass '
                + 'only the faces of one side in faceIds: that is the blank to cut, without the edge strips.',
            input: z.object({
                body: existingBody,
                faceIds: z.array(id).optional().describe('Only these faces. Default every face.'),
                format: z.enum(['pdf', 'svg']).default('pdf'),
                paper: z.enum(['A4', 'A3', 'A2', 'A1', 'A0', 'A5', 'Letter', 'Legal', 'Tabloid']).default('A4'),
                ratio: z.number().positive().optional().describe('Model to paper: 1 is full size, 0.02 is 1:50. Default: the largest standard scale that fits.'),
                path: z.string().optional(),
            }),
            readOnly: true,
            run: async ({ body, faceIds, format, paper, ratio, path }) => {
                const missing = needBody(model, body);
                if (missing) return missing;
                const out = await exportPaper(model.get(body)!, model.units, { faceIds, format, paper, ratio });
                const files: string[] = [];
                if (out.pdf !== undefined) {
                    const file = outputPath(session, path, `${body.replace(/\s+/g, '-')}.pattern.pdf`);
                    writeFileSync(file, Buffer.from(out.pdf, 'latin1'));
                    files.push(file);
                } else {
                    for (const [i, svg] of (out.svgPages ?? []).entries()) {
                        const file = outputPath(session, path ? path.replace(/(\.svg)?$/i, `-${i + 1}.svg`) : undefined, `${body.replace(/\s+/g, '-')}.pattern-${i + 1}.svg`);
                        writeFileSync(file, svg, 'utf-8');
                        files.push(file);
                    }
                }
                return okResult(`Wrote ${files.length} file(s): ${out.parts} part(s) on ${out.pages} page(s) at 1:${round(1 / out.ratio)}.`, {
                    files, parts: out.parts, pieces: out.pieces, pages: out.pages, ratio: round(out.ratio), refused: out.refused,
                });
            },
        }),
    ];
}
