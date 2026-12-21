/**
 * The MeshGL emitter on the tessellation core (plan 2026-11-24, slice T3):
 * a half-edge mesh as the indexed triangle soup `manifold-3d` reads (the
 * composer, section, hidden line, mesh-print export), every face sampled by
 * the core's face samplers ({@link ./FaceSamplers.ts}) over one shared rim
 * sampler ({@link ./RimSampler.ts}) under {@link meshRule}.
 *
 * What the core returns is already manifold along every rim: the two faces
 * of an edge read the same samples, the twin's reversed. The emitter welds
 * the points into one table by position (`COMPOSER_WELD_REL` of the model's
 * size, as the converter always did) and keeps every triangle the weld does
 * not collapse; a dropped sliver would be a hole `manifold-3d` does not
 * close.
 *
 * The samplers' degeneracy floors (a loop's normal, a strip's ruling) read
 * the running Boolean band (`BooleanScale`); the emitter runs them under the
 * band of the mesh it emits, so they scale with it as they do in a Boolean.
 *
 * A face the core refuses for the BSP (`BooleanTessellationRejection`) is
 * emitted the way the converter's last resort always did: a holed strip
 * whose holes will not trim comes out filled (and is reported, so the
 * viewport keeps its own path for it), anything else (a twisted n-sided
 * ruled face) flat over its dense boundary.
 * @internal
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { RimSampler } from './RimSampler';
import { faceRoute, sampleFace, sampleFilledStripFace, samplePlanarFace, type FaceRoute } from './FaceSamplers';
import type { SampledFace } from './SampledFace';
import { meshRule } from './SamplingRule';
import { BooleanTessellationRejection } from './TessellationRejection';
import { surfaceSize, type ChordDeviation } from './RenderDeviation';
import { booleanBandFor, withBooleanBand } from './BooleanScale';
import { COMPOSER_WELD_REL } from '../math/tolerances/halfEdge';

/**
 * One mesh emitted on the core: the welded position table (float64, flat
 * xyz), triangles over it, the source face of each, which faces came off
 * a curved sampler, and the samples of each emitted face's loop edges.
 * @internal
 */
export interface CoreSoup {
    readonly positions: number[];
    readonly tris: number[];
    /** Per triangle, the id of the face it came from. */
    readonly triFaces: string[];
    /** Faces a curved sampler emitted (every route but `planar`). */
    readonly curvedFaceIds: Set<string>;
    /** Holed strips whose holes would not trim, so they came out filled. */
    readonly holeFilledFaceIds: Set<string>;
    /** Half-edge id → position indices, walk order. */
    readonly edgeSampleIndices: Map<string, number[]>;
}

/**
 * Emit `mesh`'s faces (those in `faceFilter`, when given) at `deviation`.
 * @internal
 */
export function emitCoreSoup(mesh: HalfEdgeMesh, deviation: ChordDeviation, faceFilter?: ReadonlySet<string>): CoreSoup {
    return withBooleanBand(booleanBandFor([mesh]), () => emit(mesh, deviation, faceFilter));
}

function emit(mesh: HalfEdgeMesh, deviation: ChordDeviation, faceFilter?: ReadonlySet<string>): CoreSoup {
    let modelSize = 0;
    for (const face of mesh.faces.values()) {
        if (!faceFilter || faceFilter.has(face.id)) modelSize = Math.max(modelSize, surfaceSize(face));
    }
    const quant = 1 / (COMPOSER_WELD_REL * (modelSize > 0 ? Math.min(1, modelSize) : 1));
    const positions: number[] = [];
    const byKey = new Map<string, number>();
    const indexOf = (x: number, y: number, z: number): number => {
        const key = `${Math.round(x * quant)}|${Math.round(y * quant)}|${Math.round(z * quant)}`;
        let i = byKey.get(key);
        if (i === undefined) {
            i = positions.length / 3;
            positions.push(x, y, z);
            byKey.set(key, i);
        }
        return i;
    };

    const sampler = new RimSampler(mesh, meshRule(deviation));
    const tris: number[] = [];
    const triFaces: string[] = [];
    const curvedFaceIds = new Set<string>();
    const holeFilledFaceIds = new Set<string>();
    const edgeSampleIndices = new Map<string, number[]>();
    for (const face of mesh.faces.values()) {
        if (faceFilter && !faceFilter.has(face.id)) continue;
        const one = sampleCoreFace(mesh, face, sampler);
        if (!one) continue;
        const { sampled } = one;
        if (one.holeFilled) holeFilledFaceIds.add(face.id);
        if (one.curved) curvedFaceIds.add(face.id);
        const local = sampled.positions.map((p) => indexOf(p.x, p.y, p.z));
        const t = sampled.triangles;
        for (let k = 0; k < t.length; k += 3) {
            const a = local[t[k]], b = local[t[k + 1]], c = local[t[k + 2]];
            if (a === b || b === c || a === c) continue;
            tris.push(a, b, c);
            triFaces.push(face.id);
        }
        for (let li = -1; li < face.innerLoops.length; li++) {
            for (const he of mesh.getFaceHalfEdges(face, li < 0 ? undefined : li)) {
                if (edgeSampleIndices.has(he.id)) continue;
                edgeSampleIndices.set(he.id, sampler.polylineOf(he).map((p) => indexOf(p.x, p.y, p.z)));
            }
        }
    }
    return { positions, tris, triFaces, curvedFaceIds, holeFilledFaceIds, edgeSampleIndices };
}

/**
 * One face sampled by the tessellation core, routed as every emitter
 * routes it: by its own route, a holed strip whose holes will not trim
 * filled (`holeFilled`), anything else that refuses flat over its
 * boundary. `curved` when it came off a curved route, `route` the route
 * it came off (`null`: flat over its boundary). `null` when nothing
 * samples it.
 * @internal
 */
export function sampleCoreFace(
    mesh: HalfEdgeMesh,
    face: Face,
    sampler: RimSampler,
): { sampled: SampledFace; curved: boolean; holeFilled: boolean; route: FaceRoute['kind'] | null } | null {
    let route: FaceRoute | null = null;
    let sampled: SampledFace | null = null;
    let holeFilled = false;
    try {
        route = faceRoute(mesh, face, sampler);
        sampled = sampleFace(mesh, face, route, sampler);
    } catch (err) {
        if (!(err instanceof BooleanTessellationRejection)) throw err;
        // A holed strip whose holes will not trim comes out filled, and
        // says so; anything else, flat over its boundary.
        if (route?.kind === 'strip' && face.innerLoops.length > 0) {
            sampled = sampleFilledStripFace(face, sampler);
            holeFilled = sampled !== null;
        } else {
            route = null;
        }
    }
    if (!sampled && route?.kind !== 'planar') {
        sampled = samplePlanarFace(mesh, face, sampler);
        route = null;
    }
    if (!sampled) return null;
    return { sampled, curved: !!route && route.kind !== 'planar', holeFilled, route: route?.kind ?? null };
}
