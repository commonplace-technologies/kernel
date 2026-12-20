/**
 * Two curved faces on one surface that the face × face solve reads as
 * touching along many tangent curves and never overlapping, even in the
 * band they lie on one surface within: an overlap it missed.
 *
 * Two walls on one cylinder that overlap in a thin strip only (a box
 * pushed past a cylinder's rim through a hole in its wall, the strip
 * 3e-4 tall) came back as 1,170 tangent rulings; the imprint then cut
 * each one into both faces and tested every piece, for the best part of
 * an hour. Such a pair is declined at once (`imprint-refused`), so the
 * Boolean takes its fallback and a push its typed refusal.
 *
 * @module
 */
import type { Face } from './HalfEdgeMesh';

/**
 * Tangent curves past which a pair on one surface with no overlap is read
 * as an overlap the solve missed. Two faces tangent along their rulings
 * meet along one or two lines; a missed overlap gives one per sample of
 * the strip, hundreds.
 */
const MISSED_OVERLAP_CURVES = 64;

/**
 * The refusal for a pair of faces on one surface (`cosurface`, the band
 * they were re-solved in) that the re-solve `w` still reads as only
 * tangent curves, more than {@link MISSED_OVERLAP_CURVES} of them; `null`
 * for any other.
 * @internal
 */
export function missedOverlap(
    fa: Face, fb: Face, w: { kind: string; curves?: ReadonlyArray<{ tangent?: boolean }>; overlap?: unknown },
): string | null {
    if (w.kind !== 'intersection' || w.overlap || !w.curves || w.curves.length <= MISSED_OVERLAP_CURVES) return null;
    if (!w.curves.every((c) => c.tangent)) return null;
    return `Faces ${fa.id} and ${fb.id} lie on one surface, but the solve reads ${w.curves.length} tangent curves and no overlap between them`;
}
