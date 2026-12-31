/**
 * ADR-123 D2 — a crease's mark: what the person wants an edge of a sheet
 * to do when the sheet is folded. Intent only, never geometry: the fold
 * angle an edge has is read off its two faces, and an unmarked edge of a
 * sheet is still a crease (it folds whichever way the mechanism needs).
 *
 * Carried on both halves of the edge, saved omit-when-absent, so undo,
 * redo and save carry it as they carry `lineage`. The kernel never reads
 * it. An edit that retires the edge drops the mark with it (ADR-112 D1's
 * rule for identity-keyed records: dropped, never misapplied).
 *
 * @module
 */

/**
 * Mountain or valley, seen from the sheet's front (the side its faces'
 * normals point to): a valley closes the two front sides towards each
 * other, a mountain opens them.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CreaseKind = 'mountain' | 'valley';

/**
 * A crease's mark.
 * @internal
 */
export interface CreaseMark {
    /** Mountain or valley. */
    readonly kind: CreaseKind;
    /**
     * The fold angle the mark asks for, in degrees, 0 (flat) to 180
     * (folded shut). Absent means 180.
     */
    readonly angle?: number;
}

/**
 * The fold angle a mark asks for, in degrees.
 * @internal
 */
export function creaseTargetDegrees(mark: CreaseMark): number {
    return mark.angle ?? 180;
}

/**
 * A copy that shares nothing with `mark`.
 * @internal
 */
export function cloneCreaseMark(mark: CreaseMark): CreaseMark {
    return mark.angle === undefined ? { kind: mark.kind } : { kind: mark.kind, angle: mark.angle };
}

/**
 * The mark a saved value names, or `undefined` for anything that is not
 * one (an older or foreign file loads with the edge unmarked).
 * @internal
 */
export function parseCreaseMark(value: unknown): CreaseMark | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const { kind, angle } = value as { kind?: unknown; angle?: unknown };
    if (kind !== 'mountain' && kind !== 'valley') return undefined;
    if (angle === undefined) return { kind };
    if (typeof angle !== 'number' || !Number.isFinite(angle) || angle < 0 || angle > 180) return { kind };
    return { kind, angle };
}

/**
 * A flexible Fold's strain on an edge (`HalfEdge.foldStrain`): a finite
 * fraction above −1 and below 1, not 0. Returns `undefined` for
 * anything else, so an older or foreign file loads without one.
 * @internal
 */
export function parseFoldStrain(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value > -1 && value < 1 && value !== 0 ? value : undefined;
}

/**
 * The fold angles a crease had after each step of its
 * sheet's fold sequence, in degrees, positive a mountain (the Fold verb's
 * sign); the flat sheet before step 1 is no entry. On both halves, saved
 * omit-when-absent. A crease with none was flat at every step (it was
 * drawn later); one whose count differs from its sheet's ends the
 * sequence (`storedFoldSteps`). Returns `undefined` for anything that is
 * not such a list, so an older or foreign file loads without one.
 * @internal
 */
export function parseFoldSteps(value: unknown): number[] | undefined {
    if (!Array.isArray(value) || value.length === 0) return undefined;
    return value.every((d) => typeof d === 'number' && Number.isFinite(d) && d >= -180 && d <= 180) ? [...value as number[]] : undefined;
}
