/**
 * ADR-108 K7 item (1) in the exact Boolean's imprint (`SolidImprint`
 * step 3): a window pane or a decal on a band (a `host-patch` face, offset
 * 0) that the other solid crosses is cut with its band.
 *
 * Each face of a solid is cut by the curves the other solid meets it in.
 * A curve on the band stops at the feature's rim, as the feature is a face
 * of its own; the general imprint takes no `host-patch` face, so the
 * feature's own curves are restated in the band's `(u, v)` and cut under
 * the decal rule (`cutBandFeatures`, as a cut by a sheet across the band
 * cuts the feature first), and the band's cut reads the feature, and any
 * piece of it made here, as cut with it (`featuresCut`), rather than
 * refusing `band-hosts-features`.
 * @internal
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { imprint, sliceImprintCurve, type ImprintCurve, type ImprintOptions, type ImprintResult } from './Imprint';
import { cutBandFeatures } from './BandFeatureCut';

/**
 * The imprint of one curve on the pieces `near` of `face`, for the faces
 * of `mesh` cut by `curves`. A feature's curve is cut on the feature
 * through its band; a curve on any other face goes to `imprint`, with the
 * features crossed here read as cut.
 * @internal
 */
export function featureAwareImprint(
    mesh: HalfEdgeMesh, curves: ReadonlyMap<Face, readonly ImprintCurve[]>,
): { entries: [Face, readonly ImprintCurve[]][]; cut: (face: Face, ic: ImprintCurve, near: Face[], opts: ImprintOptions) => ImprintResult } {
    // Features first, each cut while its band is whole.
    const entries = [...curves.entries()].sort(([f], [g]) => Number(isFeature(g)) - Number(isFeature(f)));
    const crossed = new Set([...curves.keys()].filter(isFeature).map((f) => f.id));
    if (crossed.size === 0) return { entries, cut: (_face, ic, near, opts) => imprint(mesh, [ic], near, opts) };
    const before = new Set(mesh.faces.keys());
    // A feature crossed here, or a piece of one (an id the mesh did not hold before).
    const cut = () => [...mesh.faces.values()].filter((f) => isFeature(f) && (crossed.has(f.id) || !before.has(f.id)));
    return { entries, cut: (face, ic, near, opts) => {
        if (isFeature(face) && face.surface.kind === 'host-patch') {
            const band = mesh.faces.get(face.surface.hostFaceId);
            const pieces = band ? cutBandFeatures(mesh, [ic], [band], imprint, sliceImprintCurve, [], face) : [];
            const live = pieces.filter((p) => mesh.faces.get(p.id) === p);
            if (live.length > 0) return { faces: [{ faceId: face.id, pieces: live, edges: [], wires: [], skipped: [] }], edges: [] };
        }
        return imprint(mesh, [ic], near, { ...opts, featuresCut: cut() });
    } };
}

function isFeature(f: Face): boolean {
    return f.surface.kind === 'host-patch' && f.surface.offset === 0;
}
