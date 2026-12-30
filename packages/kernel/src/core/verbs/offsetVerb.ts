/**
 * Offset as a core verb (ADR-048 the unified
 * Offset): one verb dispatched by `mode`, each the Offset tool's commit of
 * that operand, as ONE undo step through the W13 gate.
 *
 * - `push` — Push one face along its normal, square or slanted
 *   (`planOffset` and its executors: in place, a new segment, a sketch
 *   closed into a solid, the composer pocket, the through-cut, a curved
 *   wall's own offset). Undo name `Offset`.
 * - `move` — a face set moved in place, its neighbors holding their
 *   planes (`Offset faces`); `wall` — the face set given a wall of one
 *   thickness (`Offset wall`).
 * - `inset` — the frame inset of a face's outline (undo name
 *   `StateChange`, as the tool's).
 * - `chain` — the offset curve of an open planar chain of lines and arcs
 *   (`Offset edges`).
 * - `group` — several loose edges or several loose vertices moved by one
 *   vector (`Offset selection`).
 * - `ladder` — one vertex draws an edge to its moved copy (`Offset point
 *   to edge`); one edge sweeps the face to its copy, an arc in its plane
 *   the concentric arc (`Offset edge to face`).
 *
 * Exact for planar, ruled and conic offsets; a single curved face the
 * planner cannot push is refused (`curved-pull-unsupported`); a
 * sub-region pushed through comes out faceted (the composer). A push
 * through a `−1` void's far wall is refused (ADR-014 Q2,
 * `through-void-wall`). Refusals carry the tool's own codes.
 *
 * The step is `offsetStep.ts` over `core/scene/OffsetCore.ts` — the same
 * steps the Offset tool's commits run — loaded on first use so first
 * paint does not carry the kernels. What each step made or moved is
 * imprinted in the same undo step, as the tool does (ADR-108 D8).
 * @internal
 */
import { say, sentences } from '../messages/say';
import { z } from 'zod';
import { loadCommitImprint } from '../half-edge/CommitImprintCore';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { kernelPart } from '../kernelPart';
import { activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { OFFSET_CODES } from './verbCodes';

type OffsetStepModule = typeof import('./offsetStep');

let stepModule: OffsetStepModule | null = null;

/**
 * The Offset step, loaded on first use.
 * @internal
 */
export const loadOffsetStep = kernelPart('offset-step', 
    () => import('./offsetStep').then((m) => { stepModule = m; return m; }),
);

const vec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

const ids = z.array(z.string().min(1));

/**
 * The Offset modes, as {@link offsetParams} takes them.
 * @internal
 */
export const OFFSET_MODES = ['push', 'move', 'wall', 'inset', 'chain', 'group', 'ladder'] as const;

/** Which operands and amounts each mode takes: what `superRefine` checks. */
const NEEDS: Record<(typeof OFFSET_MODES)[number], { faces?: 'one' | 'some'; edges?: 'some'; amount: 'distance' | 'vector' }> = {
    push: { faces: 'one', amount: 'distance' },
    inset: { faces: 'one', amount: 'distance' },
    move: { faces: 'some', amount: 'distance' },
    wall: { faces: 'some', amount: 'distance' },
    chain: { edges: 'some', amount: 'distance' },
    group: { amount: 'vector' },
    ladder: { amount: 'vector' },
};

/**
 * The operands of {@link offsetVerb} as its checks read them (`canRun`):
 * {@link offsetParams} without its amounts required.
 * @internal
 */
export const offsetCheckParams = z
    .object({
        mode: z
            .enum(OFFSET_MODES)
            .describe(
                'What to offset, and how. `push`: Push one face along its normal (square, or slanted with `shear`). '
                + '`move`: move a face set in place, every face along its own normal, the faces beside them holding their planes '
                + '(a whole box grows or shrinks). `wall`: give a face set a wall of one thickness — the faces stay, their parallel '
                + 'copy is mitered where they meet and joined to them along the boundary (a sheet becomes a slab, faces of a solid a '
                + 'shell with its other faces opened). `inset`: frame-inset a flat straight-edged face\'s outline. `chain`: the '
                + 'offset curve of an open chain of lines and circular arcs in one plane (arcs concentric), joined to the chain at '
                + 'both ends. `group`: several loose edges, or several loose vertices, moved by one vector — each edge sweeps the '
                + 'face to its copy, each vertex draws an edge to its copy. `ladder`: one vertex draws an edge to its moved copy; '
                + 'one edge sweeps the face to its copy (an arc moved in its own plane: the concentric arc).',
            ),
        faceIds: ids
            .default([])
            .describe('`push` and `inset`: exactly one face of the mesh; `move` and `wall`: the faces (one or more).'),
        edgeIds: ids
            .default([])
            .describe(
                'Edges, either half-edge id. `chain`: the chain\'s edges, in any order; `group`: loose edges (not with '
                + '`vertexIds`); `ladder`: one edge (or one vertex in `vertexIds`).',
            ),
        vertexIds: ids
            .default([])
            .describe('`group`: loose vertices (not with `edgeIds`); `ladder`: one vertex (or one edge in `edgeIds`).'),
        distance: z
            .number()
            .finite()
            .optional()
            .describe(
                'Model units, for `push`, `move`, `wall`, `inset` and `chain`. `push` / `move`: along each face\'s outward '
                + 'normal (negative pushes in, through a solid\'s far wall past it). `wall`: the thickness, signed along the '
                + 'outward normals (negative builds it behind the faces, inside a solid). `inset`: positive inward, negative '
                + 'outward. `chain`: positive to the left of the chain walked from its end with the lower vertex id, looking '
                + 'down its plane\'s normal (or give `toward`).',
            ),
        vector: vec3
            .optional()
            .describe('`group` and `ladder`: the offset, in the mesh\'s frame and units.'),
        shear: vec3
            .optional()
            .describe(
                '`push` only: a slant — the moved face is also translated by this vector in its own plane, so the '
                + 'walls lean. Only its part in the face\'s plane is used. Flat straight-edged faces only.',
            ),
        sides: z
            .enum(['straight', 'follow'])
            .optional()
            .describe(
                '`push` only, and not with `shear`: what becomes of the sides of the push beside a face that leans off the pushed one. '
                + '`follow`: that face holds its plane, and the pushed face widens or narrows along it. `straight`: the sides go straight along the '
                + 'push. Left out, the sides of a whole face follow, those of a part of a face go straight, and so do those of a face beside one that slopes from it by a degree or less.',
            ),
        miters: z
            .boolean()
            .optional()
            .describe(
                '`inset` only: `false` leaves out the edges from each corner of the outline to its inset corner, so the frame '
                + 'is one ring around the inner face. Left out, or `true`, each side of the frame is a face of its own, mitered at the corners.',
            ),
        toward: vec3
            .optional()
            .describe('`chain` only: a point on the side to offset to, in the chain\'s plane; `distance` is then taken as a length.'),
        arcDistance: z
            .number()
            .finite()
            .optional()
            .describe(
                '`ladder` on an arc moved in its own plane: the concentric distance (signed, positive to the left of the arc), '
                + 'instead of the part of `vector` across the arc\'s midpoint.',
            ),
    })
    .superRefine((p, issue) => {
        const needs = NEEDS[p.mode];
        const say = (message: string, path: string) => issue.addIssue({ code: 'custom', message, path: [path] });
        // A count of ids its mode does not take is said as the count it
        // needs ("needs at least 1 item"), not as a value it does not take (#1554).
        const count = (path: 'faceIds' | 'edgeIds', got: number, least: number, most?: number) => {
            if (got < least) issue.addIssue({ code: 'too_small', origin: 'array', minimum: least, inclusive: true, input: p[path], path: [path] });
            else if (most !== undefined && got > most) issue.addIssue({ code: 'too_big', origin: 'array', maximum: most, inclusive: true, input: p[path], path: [path] });
        };
        if (needs.faces === 'one') count('faceIds', p.faceIds.length, 1, 1);
        if (needs.faces === 'some') count('faceIds', p.faceIds.length, 1);
        if (needs.edges === 'some') count('edgeIds', p.edgeIds.length, 1);
        if (p.sides && (p.mode !== 'push' || p.shear)) say(/* internal */ '`sides` is for a `push` without `shear`.', 'sides');
        if (p.mode === 'group' && p.edgeIds.length + p.vertexIds.length === 0) say(/* internal */ '`group` takes loose edges or loose vertices.', 'edgeIds');
        if (p.mode === 'ladder' && p.edgeIds.length + p.vertexIds.length !== 1) {
            say(/* internal */ '`ladder` takes exactly one vertex (`vertexIds`) or one edge (`edgeIds`).', 'edgeIds');
        }
        if (p.miters !== undefined && p.mode !== 'inset') say(/* internal */ '`miters` is for an `inset`.', 'miters');
    });

/**
 * The operands of {@link offsetVerb}: one Offset, by `mode`.
 * @internal
 */
export const offsetParams = offsetCheckParams
    .superRefine((p, issue) => {
        const needs = NEEDS[p.mode];
        const say = (message: string, path: string) => issue.addIssue({ code: 'custom', message, path: [path] });
        if (needs.amount === 'distance' && p.distance === undefined) say(`\`${p.mode}\` takes a \`distance\`.`, 'distance');
        if (needs.amount === 'vector' && p.vector === undefined) say(`\`${p.mode}\` takes a \`vector\`.`, 'vector');
    });

/**
 * The validated operands of {@link offsetVerb}.
 * @internal
 */
export type OffsetParams = z.infer<typeof offsetParams>;

/**
 * The operands of {@link pushFaceVerb}: Push one face (the `P`
 * chord, `tool.offset.face`).
 * @internal
 */
export const pushFaceParams = z.object({
    faceId: z.string().min(1).describe('The face of the mesh to push or pull.'),
    distance: z
        .number()
        .finite()
        .describe(
            'How far, in model units, along the face\'s outward normal: positive pulls out, negative pushes in '
            + '(through a solid\'s far wall past it).',
        ),
    shear: vec3
        .optional()
        .describe(
            'A slant: the moved face is also translated by this vector in its own plane, so the walls lean. '
            + 'Only its part in the face\'s plane is used. Flat straight-edged faces only.',
        ),
});

/**
 * The validated operands of {@link pushFaceVerb}.
 * @internal
 */
export type PushFaceParams = z.infer<typeof pushFaceParams>;

/**
 * What an Offset did: the selection the tool would leave (selection
 * contract S1) — a pushed face (or the face that now stands for it), the
 * face inside a frame inset, the faces of a face set, the chain's edges,
 * what a group or a rung made.
 * @internal
 */
export interface OffsetOutcome {
    ids: string[];
}

function editedMesh(ctx: MeshVerbContext): HalfEdgeMesh | undefined {
    try { return activeMesh(ctx); } catch { return undefined; }
}

/**
 * Offset in the mesh by `mode` (see {@link offsetParams}), as
 * one undo step, imprinting what it made or moved as the tool does.
 * Refusals: `unknown-face` / `unknown-edge` / `unknown-vertex`,
 * `nothing-to-offset`, `mixed-selection`, `not-a-chain`,
 * `curved-pull-unsupported`, `cannot-slant`, `inset-not-flat`,
 * `outset-off-face`, `edge-between-curved-faces`,
 * `surface-cannot-offset`, `past-center`, `too-far`, `meets-wall`,
 * `removes-solid`, `undercuts`, `through-void-wall`,
 * `through-unsupported`, `self-crossing-solid`, `degenerate-face`,
 * `not-in-build`, `reaches-far-wall`, `boundary-would-change`,
 * `boundary-unsupported`, and the general `zero-distance`, `loading`
 * and `cannot-build`.
 * @internal
 */
export function offsetVerb(ctx: MeshVerbContext, params: OffsetParams, run?: VerbRunOptions): VerbOutcome<OffsetOutcome, typeof OFFSET_CODES> {
    const step = (): OffsetStepModule => {
        if (!stepModule) throw new Error('The Offset step did not load.');
        return stepModule;
    };
    return runVerb(ctx, {
        name: sentences(say('step.offset')),
        codes: OFFSET_CODES,
        mesh: editedMesh(ctx),
        load: [() => loadOffsetStep().then((m) => m.prepareOffset(ctx, params)), loadCommitImprint],
        check: () => step().checkOffset(ctx, params),
        body: (notify, checked) => {
            const done = step().offsetStep(ctx, params, checked, notify);
            const value: OffsetOutcome = { ids: done.ids };
            return done.committed ? { committed: true, value } : { committed: false };
        },
    }, run);
}

/**
 * Push one face of the mesh along its normal, as one undo
 * step named `Offset` — {@link offsetVerb}'s `push`.
 * @internal
 */
export function pushFaceVerb(ctx: MeshVerbContext, params: PushFaceParams): VerbOutcome<OffsetOutcome, typeof OFFSET_CODES> {
    return offsetVerb(ctx, {
        mode: 'push',
        faceIds: [params.faceId],
        edgeIds: [],
        vertexIds: [],
        distance: params.distance,
        shear: params.shear,
    });
}
