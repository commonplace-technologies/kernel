/**
 * ADR-038 — face-kind tiers. Tier 1 (`primary`) kinds are the ones
 * authoring tools make and the docs describe: Shelden's four developable
 * types. Tier 2 (`fallback`) kinds are admitted and fully dispatched, but
 * arrive by import (NURBS ingest, IFC / STEP) rather than by drawing.
 *
 * Three kinds added after the ADR are regions of another kind's surface,
 * and take that kind's tier: a `host-patch` lies on a rail-pair face and
 * a `trimmed-rail` is a cut ruled or developable-Bézier face (both Tier
 * 1); a `trimmed-patch` is a cut grid-kind face and has the tier of its
 * patch (Tier 1 for a tangent developable, Tier 2 otherwise).
 *
 * What the tier drives: a saved document holding a Tier 2 face is
 * stamped `format: 'kernel-advanced'` (in the version blob; decision
 * 2026-10-16: every face is always written, the stamp only says so).
 * @internal
 */
import type { FaceSurface, FaceSurfaceKind } from './FaceSurface';

/** @internal */
export type FaceKindTier = 'primary' | 'fallback';

/**
 * The tier of each face kind. `'by-source'` marks a kind whose tier is
 * its source surface's ({@link tierOf}). A `Record` over every kind, so a
 * new kind does not compile until it is given a tier.
 * @internal
 */
export const FACE_KIND_TIER: Record<FaceSurfaceKind, FaceKindTier | 'by-source'> = {
    'planar': 'primary',
    'ruled': 'primary',
    'ruled-chain': 'primary', // the n-sided `ruled` face (ADR-100 amendment)
    'developable-bezier': 'primary',
    'tangent-developable': 'primary', // Tier 1 (decision 2026-05-12)
    'rational-bezier-bicubic-patch': 'fallback',
    'nurbs-surface-bicubic': 'fallback',
    'host-patch': 'primary', // its host is a rail-pair face, never itself a patch
    'trimmed-rail': 'primary', // a cut `ruled` / `developable-bezier` face
    'trimmed-patch': 'by-source', // the tier of its patch
};

/**
 * The tier of a face surface, or of its serialized form (the JSON keeps
 * `kind`, and a `trimmed-patch` keeps its `patch`). An absent surface is
 * planar.
 * @internal
 */
export function tierOf(surface: Pick<FaceSurface, 'kind'> | { kind: string; patch?: { kind: string } } | null | undefined): FaceKindTier {
    if (!surface) return 'primary';
    const tier = FACE_KIND_TIER[surface.kind as FaceSurfaceKind];
    if (tier === 'by-source') {
        const patch = (surface as { patch?: { kind: string } }).patch;
        return patch ? tierOf(patch) : 'fallback';
    }
    // An unknown kind (a newer writer) is not one this build authors.
    return tier ?? 'fallback';
}

/** @internal */
export function isTier1(surface: Parameters<typeof tierOf>[0]): boolean {
    return tierOf(surface) === 'primary';
}

/** @internal */
export function isTier2(surface: Parameters<typeof tierOf>[0]): boolean {
    return tierOf(surface) === 'fallback';
}

/**
 * Does a saved scene-graph payload hold a Tier 2
 * face? Reads `definitions[].geometry.faces[].surface`; a face with no
 * `surface` is planar.
 * @internal
 */
export function documentHasTier2Faces(modeler: object): boolean {
    const definitions = (modeler as { definitions?: unknown }).definitions;
    if (!Array.isArray(definitions)) return false;
    for (const def of definitions) {
        const faces = (def as { geometry?: { faces?: unknown } } | null)?.geometry?.faces;
        if (!Array.isArray(faces)) continue;
        for (const f of faces) {
            const surface = (f as { surface?: { kind: string } } | null)?.surface;
            if (surface && isTier2(surface)) return true;
        }
    }
    return false;
}
