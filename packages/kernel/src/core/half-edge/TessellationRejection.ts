/**
 * The typed refusal a face sampler raises for a face it cannot represent
 * honestly (an earlier holed-curved-face family, and the twisted
 * n-sided face). Moved from `bsp/TessellationGateway.ts` with the samplers
 * (plan 2026-11-24, slice T2′); the gateway re-exports it.
 * @internal
 */
import type { Face } from './HalfEdgeMesh';


// ─── Curved-face inner-loop policy rejection ────────────────────────

/** Canonical rejection tag for the holed-curved-face policy rejection —
 * grep-stable, mirrors the `NonManifoldSanitizer` tag convention.
 * @internal */
export const BSP_HOLED_CURVED_FACE_TAG = 'bsp-holed-curved-face';

/**
 * Which residual sub-case of the holed-curved-face family was
 * rejected. All four share the {@link BSP_HOLED_CURVED_FACE_TAG} tag
 * (grep-stable across the narrowing) and differ only in the
 * user-facing sentence and the structural close each one needs.
 *
 *  - `closed-band-wall` — a ruled strip whose rails are self-loops (a
 *    monogon / full-circle cylinder wall) whose `u` seam cannot be
 *    placed. The domain wraps, so the seam has to fall on a ruling that
 *    misses every hole ring ({@link ../math/ClosedBandSeam.ts}); this fires
 *    only when the openings run nearly the whole way round (no gap a
 *    full `u` column wide) AND no ruling runs cleanly through them
 *    either (since 2026-11-28 the seam may cross an opening, see
 *    `resolveSeamThroughRings` and `math/SeamBite.ts`), when a ring WINDS around the band (a slot
 *    all the way round rather than a window), or when only ONE of the
 *    two rails is a self-loop (the open rail's endpoints pin the `u`
 *    origin, so it cannot be rotated with the closed one).
 *  - `inner-loop-off-surface` — an inner-loop vertex does not lie on
 *    the host's rail-pair surface within tolerance, so its `(u, v)`
 *    pre-image would place the hole outline somewhere it isn't.
 *  - `inner-loop-uv-inverse-failed` — the rail-pair inverse did not
 *    converge for an inner-loop vertex (degenerate rulings). It cannot
 *    fire for a `developed-arc` ring (ADR-026 4c-4): that ring's `(u, v)`
 *    comes straight from its descriptor, with no inversion.
 *  - `host-patch-unsupported` — a `host-patch` face (or the side wall of
 *    an Offset bump) the gateway cannot place on its host's frame: its
 *    host is missing or has no rail pair (validator rules 18 / 7d report
 *    that state), or — for a patch lifted off the wall (`offset ≠ 0`, the
 *    4c-7 Offset cap) — the host has no v1 development to lift it along.
 *    An `offset = 0` pane or decal is emitted since 4c-4; an Offset cap
 *    and its wall since 4c-7.
 * @internal
 */
export type BooleanTessellationRejectionReason =
    | 'closed-band-wall'
    | 'inner-loop-off-surface'
    | 'inner-loop-uv-inverse-failed'
    | 'host-patch-unsupported'
    | 'ruled-chain-unsupported';

/** User-facing sentence per rejection reason. Appended to the shared
 * prefix so the toast names the actual obstruction and the recovery. */
const REJECTION_DETAIL: Record<BooleanTessellationRejectionReason, string> = {
    'closed-band-wall':
        /* internal */ `isn't supported when the openings leave no clear strip of a ` +
        `seamless full-circle wall: this wall is openings nearly the ` +
        `whole way round. Leave a wider band of solid wall between the ` +
        `openings, split the wall into two or more faces, or fill one ` +
        `opening, and try again.`,
    'inner-loop-off-surface':
        /* internal */ `couldn't be measured: the opening's outline doesn't lie on the ` +
        `curved surface. Re-draw the opening on the face and try again.`,
    'inner-loop-uv-inverse-failed':
        /* internal */ `couldn't be placed on this curved surface — its outline can't ` +
        `be resolved against the surface's own parameters, which happens ` +
        `where the surface collapses (a cone tip, a zero-width ruling). ` +
        `Fill or remove the opening, or rebuild the wall, and try again.`,
    'host-patch-unsupported':
        /* internal */ `isn't supported when the opening holds a pane (or a raised ` +
        `circle) that can't be placed on its wall — the wall is missing, ` +
        `or is not a cylinder or cone. Delete the pane (keeping the ` +
        `opening) and try again.`,
    'ruled-chain-unsupported':
        /* internal */ `isn't supported yet on a twisted face with more than four ` +
        `corners. Flatten the face, or Fold it (Tab while moving), and ` +
        `try again.`,
};

/**
 * Typed error for the holed-curved-face policy rejection.
 *
 * A curved tessellator that samples the face's FULL parameter domain
 * and never reads `face.innerLoops` lets a holed curved wall (e.g. a
 * cylinder side face carrying an inscribed window) enter the Boolean as
 * a SOLID strip, with the hole silently filled in before the operation
 * starts. An earlier change closed that for the `ruled` /
 * `developable-bezier` strip (real `(u, v)` trim — see
 * `../math/RuledStripTrim.ts`); this rejection now covers only the residual
 * sub-cases enumerated by {@link BooleanTessellationRejectionReason},
 * where the gateway cannot represent the hole honestly.
 *
 * Follows the ADR-034 `NonManifoldRejection` precedent: a typed Error
 * whose `message` IS the toast-ready user message, so `MeshBoolean`
 * can map it onto a structured `{ ok: false, reason:
 * 'unsupported-input' }` and the Boolean operation hook surfaces it via
 * the host's error display unchanged.
 * @internal
 */
export class BooleanTessellationRejection extends Error {
    /** The offending kernel face's id. */
    readonly faceId: string;
    /** The face's surface kind ('ruled', 'nurbs-surface-bicubic', …). */
    readonly surfaceKind: string;
    /** Canonical machine-greppable tag. */
    readonly tag = BSP_HOLED_CURVED_FACE_TAG;
    /** Which residual sub-case fired. */
    readonly reason: BooleanTessellationRejectionReason;
    constructor(
        face: Face,
        reason: BooleanTessellationRejectionReason,
    ) {
        super(
            /* internal */ (reason === 'ruled-chain-unsupported'
                ? `Boolean operations ${REJECTION_DETAIL[reason]} `
                : `Boolean operations on a curved face with an opening ` +
                  `(window or hole) ${REJECTION_DETAIL[reason]} `) +
            `Tag: ${BSP_HOLED_CURVED_FACE_TAG} (${reason})`,
        );
        this.name = 'BooleanTessellationRejection';
        this.faceId = face.id;
        this.surfaceKind = face.surface.kind;
        this.reason = reason;
    }
}
