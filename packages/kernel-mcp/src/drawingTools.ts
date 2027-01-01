/**
 * The tools that read a drawing's geometry: `section` (where a plane cuts
 * the models) and `view_lines` (the lines and faces seen from a
 * direction). They read the scene and change nothing.
 */
import { z } from 'zod';
import { section, view as viewOf } from '@commonplace-technologies/kernel';
import { round, roundV } from './read';
import type { Scene } from './scene';
import { defineTool, errorResult, okResult, type ToolDefinition, type ToolResult } from './protocol';
import { VIEWS, type Vec3, type ViewName } from './render';

const vec3 = z.tuple([z.number(), z.number(), z.number()]);

/** A refusal the scene makes itself, as the kernel gives its own. */
function refuse(code: string, message: string, kind: 'operands'): ToolResult {
    return errorResult(message, { code, message, kind });
}

/**
 * `section` and `view_lines`, over the scene's models.
 * @internal
 */
export function buildDrawingTools(scene: Scene): ToolDefinition[] {
    return [
    defineTool({
        name: 'section',
        title: 'Cut a section',
        description: 'Where a plane cuts the models: a plan (normal [0, 0, 1], looking down) or a section, without changing anything. '
            + 'Returns the areas to fill, each an outline and its holes as points in the plane (u across, v up the page, '
            + 'as frame says), its exact area and the faces its outline runs along; and lines where the plane crosses '
            + 'an open sheet. A plane lying on a face gives the area just behind it.',
        input: z.object({
            origin: vec3.describe('A point on the plane.'),
            normal: vec3.describe('The plane\'s normal, toward the viewer: [0, 0, 1] for a plan.'),
            models: z.array(z.string()).optional().describe('Only these models. Default all.'),
            within: z.object({
                u: z.tuple([z.number(), z.number()]).optional().describe('The range of u to keep, lower first.'),
                v: z.tuple([z.number(), z.number()]).optional().describe('The range of v to keep, lower first.'),
            }).optional().describe('Keep only this strip of the plane.'),
        }),
        readOnly: true,
        run: async ({ origin, normal, models, within }) => {
            if (!normal.some((x) => x !== 0)) return refuse('invalid-operands', 'The plane\'s normal is zero.', 'operands');
            const chosen = scene.list().filter((b) => !models || models.includes(b.name));
            const s = section(chosen.map((b) => ({ model: b.model })), { origin, normal }, within ? { within } : {});
            const pts = (p: readonly (readonly [number, number])[]) => p.map(([u, v]) => [round(u), round(v)]);
            const regions = s.regions.map((r) => ({
                model: chosen[r.body].name,
                area: round(r.area),
                outline: pts(r.outline.points),
                holes: r.holes.map((h) => pts(h.points)),
                faceIds: [...new Set(r.outline.pieces.map((p) => p.faceId))],
            }));
            const traces = s.traces.map((t) => ({ model: chosen[t.body].name, points: pts(t.points), faceIds: t.pieces.map((p) => p.faceId) }));
            const total = s.regions.reduce((a, r) => a + r.area, 0);
            return okResult(`${regions.length} area(s) to fill, ${round(total)} in all${traces.length ? `, and ${traces.length} line(s) across open sheets` : ''}.`, {
                frame: { origin: roundV(s.frame.origin), normal: roundV(s.frame.normal), uAxis: roundV(s.frame.uAxis), vAxis: roundV(s.frame.vAxis) },
                regions,
                traces,
                units: scene.units,
            });
        },
    }),
    defineTool({
        name: 'view_lines',
        title: 'Read a view\'s lines',
        description: 'The geometry of a drawing seen from a direction, without changing anything: every piece of every edge and '
            + 'silhouette, each marked hidden or not, and where each face shows, as points in the view (u right, v up, as frame '
            + 'says). With cut, only what lies beyond the plane is seen and the section there is summed up: a plan '
            + '(view top, cut at eye height) or a section drawing.',
        input: z.object({
            view: z.enum(Object.keys(VIEWS) as [ViewName, ...ViewName[]]).default('front')
                .describe('iso looks from the front right, above; top looks down; front looks along +Y.'),
            direction: vec3.optional().describe('Instead of `view`: the direction the eye looks along.'),
            cut: z.object({
                origin: vec3.describe('A point on the plane.'),
                normal: vec3.describe('The plane\'s normal: along the direction looked, either way.'),
            }).optional().describe('A plane to cut at, facing the eye: only what lies beyond it is seen.'),
            beyond: z.number().positive().optional().describe('How far past the cut to look. Needs cut.'),
            models: z.array(z.string()).optional().describe('Only these models. Default all.'),
            within: z.object({
                u: z.tuple([z.number(), z.number()]).optional().describe('The range of u to keep, lower first.'),
                v: z.tuple([z.number(), z.number()]).optional().describe('The range of v to keep, lower first.'),
            }).optional().describe('Keep only this strip of the view.'),
        }),
        readOnly: true,
        run: async ({ view, direction, cut, beyond, models, within }) => {
            const chosen = scene.list().filter((b) => !models || models.includes(b.name));
            let v: ReturnType<typeof viewOf>;
            try {
                v = viewOf(chosen.map((b) => ({ model: b.model })), {
                    direction: direction ?? [...VIEWS[view]] as Vec3,
                    ...(cut ? { cut } : {}), ...(beyond !== undefined ? { beyond } : {}), ...(within ? { within } : {}),
                });
            } catch (e) {
                return refuse('invalid-operands', e instanceof Error ? e.message.replace(/^view: /, '') : String(e), 'operands');
            }
            const pts = (p: readonly (readonly [number, number])[]) => p.map(([u, w]) => [round(u), round(w)]);
            const lines = v.lines.map((l) => ({
                model: chosen[l.body].name,
                ...(l.kind === 'edge' ? { edgeId: l.edgeId } : { faceId: l.faceId }),
                kind: l.kind, hidden: l.hidden, points: pts(l.points), depth: roundV(l.depth),
            }));
            const faces = v.faces.map((f) => ({
                    model: chosen[f.body].name, faceId: f.faceId, area: round(f.area),
                    outline: pts(f.outline), holes: f.holes.map(pts), at: roundV(f.at), clearance: round(f.clearance),
                }));
            const section = v.section ? {
                regions: v.section.regions.map((r) => ({ model: chosen[r.body].name, area: round(r.area), outline: pts(r.outline.points) })),
                traces: v.section.traces.length,
            } : undefined;
            const hidden = v.lines.filter((l) => l.hidden).length;
            const unchecked = { models: v.unchecked.bodies.map((i) => chosen[i].name), faces: v.unchecked.faces.map((f) => ({ model: chosen[f.body].name, faceId: f.faceId })) };
            return okResult(`${lines.length} line(s), ${hidden} hidden; ${faces.length} face region(s)${section ? `; ${section.regions.length} area(s) cut` : ''}.`, {
                frame: { right: roundV(v.frame.right), up: roundV(v.frame.up), forward: roundV(v.frame.forward) },
                lines, faces, ...(section ? { section } : {}), unchecked, units: scene.units,
            });
        },
    }),
    ];
}
