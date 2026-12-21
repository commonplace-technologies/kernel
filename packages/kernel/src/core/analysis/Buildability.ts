/**
 * ADR-113 B0 — how a face can be built, read off geometry the kernel
 * already has (ADR-113 D3, the stock-free half). Every face falls in one
 * of four classes:
 *
 * | Class | Built from | Framing |
 * |---|---|---|
 * | `planar` | flat sheets | any rule; members flush |
 * | `developable` | one bent sheet (ADR-098 exact development) | members along rulings, flush |
 * | `twisted-ruled` | strips within the twist tolerance (ADR-098) | members along rulings, each with a twist |
 * | `doubly-curved` | gores or strips (ADR-098) | ribs only |
 *
 * A bent sheet's minimum bend radius needs a stock (ADR-113 D2): it is
 * checked in `SheetStock.ts` (`checkSheetBuild`, `checkFaceBend`), which
 * reads this class. The Patch tool shows this class before commit
 * (ADR-117 D6); the Flat Pattern panel shows it for the selection.
 */
import { say } from '../messages/say';
import { sentencesAtLoad } from '../messages/sayAtLoad';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { FaceSurface } from '../half-edge/FaceSurface';
import { railHostOf } from '../half-edge/RailHostView';
import { ruledChainRails, ruledChainTwist } from '../half-edge/RuledChain';
import { facePlanarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { railIsPoint } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { analyzeDevelopability, isDevelopable } from './Developability';
import { circularFace } from './CircularFace';
import { paperReading } from './PaperCertificate';

/**
 * The four ADR-113 D3 classes.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type BuildClass = 'planar' | 'developable' | 'twisted-ruled' | 'doubly-curved';

/**
 * How each class is built, in the words the Flat Pattern panel shows.
 * @internal
 */
export const BUILD_ROUTE: Record<BuildClass, string> = {
    'planar': sentencesAtLoad(say('term.build-planar')),
    'developable': sentencesAtLoad(say('term.build-developable')),
    'twisted-ruled': sentencesAtLoad(say('term.build-twisted-ruled')),
    'doubly-curved': sentencesAtLoad(say('term.build-doubly-curved')),
};

/**
 * The class `face` is built as, or `null` when it cannot be read (a
 * stale descriptor, a cut wall whose rail view has not loaded).
 * @internal
 */
export function buildClassOf(mesh: HalfEdgeMesh, face: Face): BuildClass | null {
    let f = face;
    if (f.surface.kind === 'host-patch') {
        const host = mesh.faces.get(f.surface.hostFaceId);
        if (!host) return null;
        f = host;
    }
    // Paper by construction or by an exact reading (plan 202 K7): a
    // flat sheet or one bent sheet, whatever kind stores it. Only what no
    // closed form shows is measured below, and `measured` is never read
    // as `constructed`.
    const paper = paperReading(mesh, f);
    if (paper) return paper.flat ? 'planar' : 'developable';
    const s = f.surface;
    switch (s.kind) {
        case 'planar':
            return 'planar';
        case 'developable-bezier':
        case 'tangent-developable':
            return 'developable';
        case 'ruled':
            // A circular cylinder or cone, read off its rails (ADR-134 D2).
            if (circularFace(f)) return 'developable';
            return isDevelopable(f) ? 'developable' : 'twisted-ruled';
        case 'ruled-chain': {
            // Straight-edged rails: each strip between breakpoints is a
            // bilinear patch, flat when its four corners are in a plane.
            const r = ruledChainRails(mesh, f, s);
            if (!r) return null;
            const band = facePlanarityBand(scaleFor([...r.a, ...r.b]), TOLERANCES.facePlanarity, TOLERANCES.facePlanarity);
            return ruledChainTwist(r).worst <= band ? 'developable' : 'twisted-ruled';
        }
        case 'trimmed-rail': {
            // A cone's tip (one rail a point) is a cone: developable.
            if (railIsPoint(s.rails.railA) || railIsPoint(s.rails.railB)) return 'developable';
            if (s.sourceKind === 'developable-bezier') return 'developable';
            if (circularFace(f)) return 'developable';
            const view = railHostOf(f);
            if (!view) return null;
            return isDevelopable(view) ? 'developable' : 'twisted-ruled';
        }
        case 'trimmed-patch':
        case 'rational-bezier-bicubic-patch':
        case 'nurbs-surface-bicubic': {
            // A grid surface (every imported curved face that is not a rail
            // pair, a NURBS surface of any degree included): read by its
            // curvature, so an imported cylinder or cone is developable.
            const d = analyzeDevelopability(f);
            if (d.undetermined) return null;
            return d.isDevelopable ? 'developable' : 'doubly-curved';
        }
        default:
            return null;
    }
}

/**
 * The class of a fill's surface before it is a face: the Patch tool's
 * preview (ADR-117 D6), where the frame has no face yet. Only the kinds a
 * fill makes are read; any other is `null`.
 * @internal
 */
export function buildClassOfFill(surface: FaceSurface): BuildClass | null {
    switch (surface.kind) {
        case 'planar':
            return 'planar';
        case 'ruled':
            return isDevelopable({ surface } as Face) ? 'developable' : 'twisted-ruled';
        case 'rational-bezier-bicubic-patch':
            return isDevelopable({ surface } as Face) ? 'developable' : 'doubly-curved';
        default:
            return null;
    }
}
