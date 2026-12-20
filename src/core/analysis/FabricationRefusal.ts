/**
 * Why a face cannot be cut from a material as asked: the refusals of the
 * fabrication analyses (`CutReport.ts`, `FabricNet.ts`,
 * `MembranePattern.ts`, `ReliefSlit.ts`, `PieceSeams.ts`), each a
 * {@link Refusal} with a stable code and one plain sentence.
 * @internal
 */
import { refusalKind, type Refusal } from '../kernelShapes';

/**
 * Why a face cannot be cut from a material as asked.
 *
 * - `unknown-face`: no face has the id given.
 * - `no-such-seam`: the material has no seam of the type asked for.
 * - `not-ruled-or-patch`: the face has no rulings or iso-curves to cut
 *   along: it is neither ruled nor a patch.
 * - `cannot-lay-flat`: a piece cannot be laid on the surface.
 * - `cannot-cover`: no panel count up to the most the route tries covers
 *   the face within the material's limits.
 * - `no-bias-limit`: the woven route needs a material with a bias limit.
 * - `not-on-roll`: the membrane route needs a material cut from a roll.
 * - `roll-too-narrow`: the seam allowances take the whole roll width.
 * - `within-limits`: the piece is within the material's limits whole, so
 *   it needs no relief slit.
 * - `span-out-of-range`: the piece asked for does not lie within the face.
 * - `slit-off-piece`: the slit asked for does not lie inside the piece.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FabricationRefusalCode =
    | 'unknown-face'
    | 'no-such-seam'
    | 'not-ruled-or-patch'
    | 'cannot-lay-flat'
    | 'cannot-cover'
    | 'no-bias-limit'
    | 'not-on-roll'
    | 'roll-too-narrow'
    | 'within-limits'
    | 'span-out-of-range'
    | 'slit-off-piece';

/**
 * A fabrication refusal: its code and one plain sentence.
 * @internal
 */
export type FabricationRefusal = Refusal<FabricationRefusalCode>;

/**
 * The refusal `code` with `message`.
 * @internal
 */
export function refuse(code: FabricationRefusalCode, message: string): FabricationRefusal {
    return { code, message, kind: refusalKind(code) };
}

/**
 * Is `value` a refusal rather than a result?
 * @internal
 */
export function isRefusal(value: unknown): value is FabricationRefusal {
    return typeof value === 'object' && value !== null && 'code' in value && 'message' in value
        && Object.keys(value).every((k) => k === 'code' || k === 'message' || k === 'kind');
}
