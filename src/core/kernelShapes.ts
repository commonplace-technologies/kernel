/**
 * The shapes every kernel package shares: a placed model (a model and
 * where it stands), a length unit, and a refusal (a stable code and a
 * sentence). The add-on packages (STEP, IFC, STL, FOLD, DXF) and view
 * drawings take and return these, so a model read by one can be written
 * or drawn by another as it stands.
 */
import type { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import type { Model } from './Model';
import { meshOf } from './half-edge/ModelTable';

/**
 * A model, and where it stands. Every reader returns placed models (with
 * what it adds: an id, a name, whether it is open), and every writer and
 * drawing takes them.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PlacedModel {
    /** The model, in its own frame. */
    readonly model: Model;
    /**
     * Where the model stands: a column-major 4 × 4 affine matrix, its
     * translation in the model's units. Where it is (the identity) when
     * left out.
     */
    readonly matrix?: ArrayLike<number>;
}

/**
 * The mesh a placed model, or a body of the older shape, stands for.
 * @internal
 */
export function placedMesh(placed: PlacedModel | Body): HalfEdgeMesh {
    return 'model' in placed && placed.model ? meshOf(placed.model) : (placed as Body).mesh;
}

/**
 * A body of the older shape: a mesh, and where it stands. Readers still
 * hand over `mesh` beside `model` until 0.3.0; writers and drawings still
 * take it. Use {@link PlacedModel}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Body {
    /**
     * The body's mesh, in its own frame.
     * @deprecated Read `model`; this field goes in 0.3.0.
     */
    readonly mesh: HalfEdgeMesh;
    /**
     * Where the body stands: a column-major 4 × 4 affine matrix, its
     * translation in the mesh's units. Where it is (the identity) when left
     * out.
     */
    readonly matrix?: ArrayLike<number>;
}

/**
 * A unit of length a file states or a writer writes in.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type LengthUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft';

/**
 * Every {@link LengthUnit}, smallest first among the metric ones.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const LENGTH_UNITS: readonly LengthUnit[] = ['mm', 'cm', 'm', 'in', 'ft'];

/**
 * Meters in one of each {@link LengthUnit}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const METERS_PER_LENGTH_UNIT: Readonly<Record<LengthUnit, number>> = {
    mm: 0.001,
    cm: 0.01,
    m: 1,
    in: 0.0254,
    ft: 0.3048,
};

/**
 * Why the kernel did not do what was asked: `code`, a stable tag a host
 * can switch on, and `message`, one plain sentence it may show as it
 * stands. A verb's error, a reader's and a writer's are each one of
 * these, under `error` in a result with `ok: false`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Refusal<C extends string = string> {
    /** The reason, as a stable code to branch on. */
    readonly code: C;
    /** The reason, in one plain sentence a host may show. */
    readonly message: string;
    /**
     * Which part of the call the reason lies in, from the outside in
     * (see {@link RefusalKind}). Codes are open and grow; kinds are
     * closed, so a host that switches on `kind` handles every refusal.
     */
    readonly kind: RefusalKind;
}

/**
 * Which part of a call a {@link Refusal} lies in, from the outside in:
 * - `operands`: the call's shape (a missing or ill-typed field, a value
 *   outside its range, a context that cannot be changed). `canRun`
 *   decides these.
 * - `reference`: an id that names nothing, or names a thing in the wrong
 *   place or role (a face that is not in the operand, two operands that
 *   are one). `canRun` decides these too.
 * - `geometry`: the call is well formed and its ids resolve, but the
 *   shapes they name have no answer the kernel can give.
 * - `loading`: a part of the kernel the call needs did not load.
 * - `internal`: the kernel failed; the call may be fine.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type RefusalKind = 'operands' | 'reference' | 'geometry' | 'loading' | 'internal';

/**
 * Every {@link RefusalKind}, in order from the outside in.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const REFUSAL_KINDS: readonly RefusalKind[] = ['operands', 'reference', 'geometry', 'loading', 'internal'];

const OPERAND_CODES: ReadonlySet<string> = new Set(['invalid-operands', 'invalid-operand', 'read-only-context', 'not-committed', 'unknown-kind']);
const REFERENCE_CODES: ReadonlySet<string> = new Set(['face-not-in-mesh', 'not-in-operand', 'no-such-step', 'same-operand', 'same-face', 'same-edge']);
const INTERNAL_CODES: ReadonlySet<string> = new Set(['threw', 'failed', 'postcondition-refused', 'kernel-rejected']);
const LOADING_CODES: ReadonlySet<string> = new Set(['load-failed', 'not-loaded']);

/**
 * The {@link RefusalKind} of a refusal code. Every code has one; a code
 * not named here lies in the geometry.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function refusalKind(code: string): RefusalKind {
    if (OPERAND_CODES.has(code)) return 'operands';
    if (REFERENCE_CODES.has(code) || code.startsWith('unknown-')) return 'reference';
    if (INTERNAL_CODES.has(code)) return 'internal';
    if (LOADING_CODES.has(code) || code.endsWith('-loading')) return 'loading';
    return 'geometry';
}

/**
 * A failure's fields while the 0.1 releases keep the old ones: the
 * {@link Refusal} under `error`, and the same code and message at the top
 * level, where readers before 0.1.5 read them.
 * @internal
 */
export function refusalFields<C extends string>(code: C, message: string): { code: C; message: string; error: Refusal<C> } {
    return { code, message, error: { code, message, kind: refusalKind(code) } };
}
