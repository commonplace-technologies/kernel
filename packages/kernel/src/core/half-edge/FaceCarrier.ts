/**
 * Plan 202 K1:
 * every face kind read as one of three surface carriers and every edge
 * curve as one of five edge carriers, with the face's binding (where its
 * surface comes from) beside it.
 *
 * This is a view over today's kinds, not a new representation: nothing is
 * stored, and the kinds stay what the document saves. Consumers that only
 * need geometry read the carrier and stop switching on ten face kinds and
 * eleven edge kinds; the later slices (K2–K6) then fold the kinds into
 * the carriers behind these functions without touching those readers.
 *
 * The tables are `Record`s over the kind unions, so a new kind does not
 * compile until it is given a carrier.
 * @internal
 */
import type { FaceSurface, FaceSurfaceKind } from './FaceSurface';
import type { GridSurfaceValue } from '../math/GridSurface';
import { tangentDevelopableRails } from '../math/GridSurface';
import type { RailPairValue } from '../math/RailPairSurface';
import type { Face } from './HalfEdgeMesh';
import { railPairOfFace } from './RailPairOfFace';
import { ruledChainRails, ruledChainStrips } from './RuledChain';

/**
 * The three surface carriers.
 * @internal
 */
export type SurfaceCarrierKind = 'plane' | 'rail-pair' | 'nurbs';

/**
 * Where a face's surface comes from: read off its own boundary edges
 * (a vertex move carries it), carried as data with the loops as trims on
 * it, or another face's surface at a normal offset.
 * @internal
 */
export type CarrierBinding = 'own-boundary' | 'by-value' | 'on-host';

/**
 * Where a face kind's developability certificate comes from (plan §3,
 * K6), before any geometry is read:
 * - `constructed`: by how the kind is made (a plane, Lang–Röschel rails,
 *   a tangent developable);
 * - `by-rails`: read off its rail pairing (circular, developable, or
 *   twisted);
 * - `by-source`: a cut face keeps its source kind's (`sourceKind`), else
 *   read off its rails;
 * - `by-host`: its host's;
 * - `by-patch`: its patch's (a tangent developable is `constructed`);
 * - `measured`: only measurement says anything (a grid surface).
 *
 * K8 stores the certificate itself; until then this column is what the
 * kind says, and `analysis/DevelopabilityCertificate.ts` reads the rest.
 * @internal
 */
export type CertificateSource = 'constructed' | 'by-rails' | 'by-source' | 'by-host' | 'by-patch' | 'measured';

/**
 * Carrier and binding of each face kind, `trimmed-patch` aside (its
 * carrier is its patch's, {@link surfaceCarrierKind}).
 * @internal
 */
export const FACE_KIND_CARRIER: Record<FaceSurfaceKind, {
    carrier: SurfaceCarrierKind | 'by-patch'; binding: CarrierBinding; certificate: CertificateSource;
}> = {
    'planar': { carrier: 'plane', binding: 'own-boundary', certificate: 'constructed' },
    'ruled': { carrier: 'rail-pair', binding: 'own-boundary', certificate: 'by-rails' },
    'ruled-chain': { carrier: 'rail-pair', binding: 'own-boundary', certificate: 'by-rails' },
    'developable-bezier': { carrier: 'rail-pair', binding: 'own-boundary', certificate: 'constructed' },
    // c(t) + s·c′(t) is linear in s: the rail pair of its s-curves at the
    // ends of its range, exactly (`tangentDevelopableRails`).
    'tangent-developable': { carrier: 'rail-pair', binding: 'by-value', certificate: 'constructed' },
    'rational-bezier-bicubic-patch': { carrier: 'nurbs', binding: 'by-value', certificate: 'measured' },
    'nurbs-surface-bicubic': { carrier: 'nurbs', binding: 'by-value', certificate: 'measured' },
    'host-patch': { carrier: 'rail-pair', binding: 'on-host', certificate: 'by-host' },
    'trimmed-rail': { carrier: 'rail-pair', binding: 'by-value', certificate: 'by-source' },
    'trimmed-patch': { carrier: 'by-patch', binding: 'by-value', certificate: 'by-patch' },
};

/** The carrier of a grid surface value (a `trimmed-patch`'s patch). */
function gridCarrier(g: { kind: string }): SurfaceCarrierKind {
    return g.kind === 'tangent-developable' ? 'rail-pair' : 'nurbs';
}

/**
 * The carrier a face surface is on. An absent surface is planar.
 * @internal
 */
export function surfaceCarrierKind(surface: FaceSurface | null | undefined): SurfaceCarrierKind {
    if (!surface) return 'plane';
    const row = FACE_KIND_CARRIER[surface.kind];
    if (row.carrier !== 'by-patch') return row.carrier;
    return gridCarrier((surface as Extract<FaceSurface, { kind: 'trimmed-patch' }>).patch);
}

/**
 * Where a face surface comes from. An absent surface is planar, read off
 * its own boundary.
 * @internal
 */
export function carrierBinding(surface: FaceSurface | null | undefined): CarrierBinding {
    return surface ? FACE_KIND_CARRIER[surface.kind].binding : 'own-boundary';
}

/**
 * A face's carrier with its geometry, by value:
 * - `plane` (the plane is the face's own, read off its loop by the caller);
 * - `rail-pair` with the pair, when it can be had by value (a
 *   `host-patch` at offset 0 is its host's pair, bound `on-host`, when
 *   the mesh is given to find the host; at any other offset it has none
 *   here);
 * - `rail-pair` as `strips` for a `ruled-chain`: one straight pair per
 *   span between the chains' breakpoints, exactly (one pair for the
 *   whole face would need a polyline rail kind, not built);
 * - `nurbs` with the grid surface value.
 *
 * `null` when the geometry is not available by value; the carrier kind
 * is still {@link surfaceCarrierKind}.
 * @internal
 */
export type SurfaceCarrier =
    | { kind: 'plane' }
    | { kind: 'rail-pair'; rails: RailPairValue; binding: CarrierBinding; strips?: undefined }
    | { kind: 'rail-pair'; strips: readonly RailPairStrip[]; binding: CarrierBinding; rails?: undefined }
    | { kind: 'nurbs'; surface: Exclude<GridSurfaceValue, { kind: 'tangent-developable' }>; binding: CarrierBinding };

/**
 * One span of a piecewise rail pair: `rails` over `[from, to]` of the
 * face's `u`.
 * @internal
 */
export interface RailPairStrip {
    from: number;
    to: number;
    rails: RailPairValue;
}

/**
 * The carrier a face lies on, with its geometry. See {@link SurfaceCarrier}.
 * @internal
 */
export function surfaceCarrierOf(face: Face, mesh?: { readonly faces: ReadonlyMap<string, Face> }): SurfaceCarrier | null {
    const s = face.surface;
    if (!s || s.kind === 'planar') return { kind: 'plane' };
    const binding = carrierBinding(s);
    switch (s.kind) {
        case 'ruled':
        case 'developable-bezier':
        case 'trimmed-rail': {
            const pair = railPairOfFace(face);
            return pair ? { kind: 'rail-pair', rails: pair.rails, binding } : null;
        }
        case 'tangent-developable': {
            const rails = tangentDevelopableRails(s);
            return rails ? { kind: 'rail-pair', rails, binding } : null;
        }
        case 'rational-bezier-bicubic-patch':
        case 'nurbs-surface-bicubic':
            return { kind: 'nurbs', surface: s, binding };
        case 'trimmed-patch': {
            const p = s.patch;
            if (p.kind === 'tangent-developable') {
                const rails = tangentDevelopableRails(p);
                return rails ? { kind: 'rail-pair', rails, binding } : null;
            }
            return { kind: 'nurbs', surface: p, binding };
        }
        case 'host-patch': {
            const host = s.offset === 0 ? mesh?.faces.get(s.hostFaceId) : undefined;
            if (!host || host === face || host.surface.kind === 'host-patch') return null;
            const base = surfaceCarrierOf(host, mesh);
            return base?.kind === 'rail-pair' ? { ...base, binding } : null;
        }
        case 'ruled-chain': {
            const r = ruledChainRails(null, face, s);
            return r ? { kind: 'rail-pair', strips: ruledChainStrips(r), binding } : null;
        }
    }
}

// The edge carriers live in `CurveCarrier.ts` (a type-only leaf, safe on
// the first-paint path); re-exported for this module's importers.
export { EDGE_KIND_CARRIER, curveCarrierKind, type CurveCarrierKind } from './CurveCarrier';
