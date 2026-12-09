/**
 * ADR-027 L4 — Loft along guide rails: the build. The derivation is
 * `LoftRailMath.ts`; the record that keeps it (ADR-091 band 4) is
 * `LoftRailRecord` in `LoftResample.ts`.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { loftFaceThroughProfiles, loftFaceToProfile } from './Loft';
import { applyLoftRailTracks, planLoftRails, scaleTolerance, type RailPiece } from './LoftRailMath';

/**
 * Why a set of rails cannot be lofted along (each with its sentence,
 * {@link LOFT_RAIL_REFUSAL}).
 * @internal
 */
export type LoftRailRefusalCode = 'rail-misses-profile' | 'rail-curve-kind' | 'rails-share-corner' | 'rail-not-a-wire';

/** @internal */
export const LOFT_RAIL_REFUSAL: Readonly<Record<LoftRailRefusalCode, string>> = {
    'rail-misses-profile':
        'Loft: a guide rail must run from a corner of the first profile to the matching corner of the last, through the matching corner of every profile between.',
    'rail-curve-kind':
        'Loft: a guide rail can be made of lines, arcs, ellipses and Béziers only, not a curve on a surface or where two surfaces meet.',
    'rails-share-corner':
        'Loft: two guide rails start at the same corner; keep one.',
    'rail-not-a-wire':
        'Loft: a guide rail must be loose edges, not the edge of a face.',
};

/**
 * A loft along rails refused before anything changed.
 * @internal
 */
export class LoftRailRefusal extends Error {
    readonly code: LoftRailRefusalCode;
    constructor(code: LoftRailRefusalCode) {
        super(LOFT_RAIL_REFUSAL[code]);
        this.name = 'LoftRailRefusal';
        this.code = code;
    }
}

/**
 * One rail: the source corner it starts at and its pieces, in order, to the last profile.
 * @internal
 */
export interface LoftRailInput {
    readonly corner: number;
    readonly pieces: readonly RailPiece[];
}

/** @internal */
export interface LoftRailResult {
    readonly sideFaces: Face[];
    readonly topFace: Face;
    /** Intervals whose walls beside a rail are faceted (no kind carries them). */
    readonly faceted: number;
    /** The band-4 record's id in `mesh.records.loftRails`. */
    readonly recordId: string;
}

/**
 * Loft `face` through `rings` (profiles 1..k as positions in its corner
 * order, as `loftFaceThroughProfiles` takes them) along `rails`, record
 * the derivation and return the solid's walls. Every rail is checked
 * before the mesh is touched; a refusal throws {@link LoftRailRefusal}.
 * @internal
 */
export function loftAlongRails(
    mesh: HalfEdgeMesh,
    face: Face,
    rings: readonly (readonly Vector3[])[],
    rails: readonly LoftRailInput[],
): LoftRailResult {
    const source = mesh.getFaceVertices(face);
    const profiles = [source.map((v) => v.position.clone()), ...rings.map((r) => r.map((p) => p.clone()))];
    const n = source.length;
    const tol = scaleTolerance(profiles.flat());
    const corners = new Set<number>();
    const segmented = rails.map((rail) => {
        if (corners.has(rail.corner)) throw new LoftRailRefusal('rails-share-corner');
        if (!(rail.corner >= 0 && rail.corner < n) || rail.pieces.length === 0) throw new LoftRailRefusal('rail-misses-profile');
        corners.add(rail.corner);
        // Cut the chain at each profile's corner, in order.
        const segments: RailPiece[][] = [];
        let current: RailPiece[] = [];
        let j = 1;
        let at = profiles[0][rail.corner];
        for (const p of rail.pieces) {
            if (p.a.distanceTo(at) > tol || j >= profiles.length) throw new LoftRailRefusal('rail-misses-profile');
            current.push(p);
            at = p.b;
            if (p.b.distanceTo(profiles[j][rail.corner]) <= tol) {
                segments.push(current);
                current = [];
                j++;
            }
        }
        if (current.length > 0 || j !== profiles.length) throw new LoftRailRefusal('rail-misses-profile');
        return { corner: rail.corner, segments };
    }).sort((x, y) => x.corner - y.corner);
    const plan = planLoftRails(profiles, segmented);

    const stations = plan.rings.slice(1);
    let topFace: Face;
    let sideFaces: Face[];
    let ringVerts: Vertex[][];
    if (stations.length >= 2) {
        const out = loftFaceThroughProfiles(mesh, face, stations);
        ({ topFace, sideFaces } = out);
        ringVerts = [source, ...out.stationVertices];
    } else {
        const out = loftFaceToProfile(mesh, face, stations[0]);
        ({ topFace, sideFaces } = out);
        ringVerts = [source, out.topVertices];
    }
    applyLoftRailTracks(mesh, ringVerts, plan.tracks);

    let recordId: string;
    let k = mesh.records.loftRails.size;
    do recordId = `loft-rail-${k++}`; while (mesh.records.loftRails.has(recordId));
    mesh.records.loftRails.set(recordId, {
        rings: ringVerts.map((ring) => ring.map((v) => v.id)),
        profiles: plan.profiles,
        s: plan.s,
        rails: segmented.map((r) => r.corner),
        weights: plan.weights,
        edges: plan.tracks.flatMap((_t, k) => segmented.map((r) => mesh.findHalfEdge(ringVerts[k][r.corner], ringVerts[k + 1][r.corner])!.id)),
    });
    return { sideFaces, topFace, faceted: plan.faceted, recordId };
}
