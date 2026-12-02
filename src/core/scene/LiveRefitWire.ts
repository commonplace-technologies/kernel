/**
 * ADR-106 Q5, option B — the live re-fit's message format: a composition
 * and its operands as structured-clonable data, so the re-fit runs in a
 * worker and the main thread only serializes the
 * input and rebuilds the (small) result.
 *
 * Meshes travel as `HalfEdgeMesh.toJSON()` snapshots: ids, positions to the
 * last bit, curves and surfaces by value. Maps travel as entry arrays.
 * @internal
 */
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { PolyhedralCompositionResult, PrimaryToComposedMaps } from '../half-edge/LiveComposer';
import type { TrimmedRailRefitReport } from '../bsp/TrimmedRailRefit';
import type { ExactTopologyState } from '../half-edge/ExactTopologyState';

/**
 * A composition result as data.
 * @internal
 */
export interface CompositionWire {
    mesh: unknown;
    interiorFaceIds: string[];
    interiorFaceToNegativeIndex: Array<[string, number]>;
    faceOrigins: Array<[string, number]>;
    cutEdgeOrigins: Array<[string, number]>;
    primaryToComposed: {
        faces: Array<[string, string[]]>;
        vertices: Array<[string, string[]]>;
        halfEdges: Array<[string, string[]]>;
    } | null;
    faceSources: {
        composedFaceToInputFaceIds: Array<[string, number[]]>;
        inputFaces: Array<[number, { sign: '+1' | '-1'; index: number; faceId: string }]>;
    } | null;
}

/**
 * One re-fit job as data. Operands with no curved face may be `null` (the re-fit reads only curved sources).
 * @internal
 */
export interface LiveRefitWireIn {
    id: number;
    composed: CompositionWire;
    positives: Array<unknown | null>;
    negatives: Array<unknown | null>;
    /**
     * The main thread's ADR-083 state, which the worker applies before the
     * job (see `ExactTopologyState`). Absent: the worker keeps its own.
     */
    topology?: ExactTopologyState;
}

/**
 * What comes back.
 * @internal
 */
export type LiveRefitWireOut =
    | {
        id: number;
        ok: true;
        composed: CompositionWire;
        report: TrimmedRailRefitReport;
        volume: { faceted: number; refitted: number; tolerance: number };
    }
    | { id: number; ok: false; reason: string; report?: TrimmedRailRefitReport };

const entries = <V>(m: ReadonlyMap<string, V> | undefined): Array<[string, V]> => (m ? [...m] : []);
const setEntries = (m: ReadonlyMap<string, ReadonlySet<string>>): Array<[string, string[]]> =>
    [...m].map(([k, s]) => [k, [...s]]);
const setMap = (a: Array<[string, string[]]>): Map<string, Set<string>> => new Map(a.map(([k, v]) => [k, new Set(v)]));

/** @internal */
export function encodeComposition(c: PolyhedralCompositionResult): CompositionWire {
    const p = c.primaryToComposed;
    const s = c.faceSources;
    return {
        mesh: c.mesh.toJSON(),
        interiorFaceIds: [...c.interiorFaceIds],
        interiorFaceToNegativeIndex: entries(c.interiorFaceToNegativeIndex),
        faceOrigins: entries(c.faceOrigins),
        cutEdgeOrigins: entries(c.cutEdgeOrigins),
        primaryToComposed: p
            ? { faces: setEntries(p.faces), vertices: setEntries(p.vertices), halfEdges: setEntries(p.halfEdges) }
            : null,
        faceSources: s
            ? {
                composedFaceToInputFaceIds: [...s.composedFaceToInputFaceIds].map(([k, v]) => [k, [...v]]),
                inputFaces: [...s.inputFaces],
            }
            : null,
    };
}

/** @internal */
export function decodeComposition(w: CompositionWire): PolyhedralCompositionResult {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(w.mesh);
    const p2c: PrimaryToComposedMaps | undefined = w.primaryToComposed
        ? {
            faces: setMap(w.primaryToComposed.faces),
            vertices: setMap(w.primaryToComposed.vertices),
            halfEdges: setMap(w.primaryToComposed.halfEdges),
        }
        : undefined;
    return {
        mesh,
        interiorFaceIds: [...w.interiorFaceIds],
        interiorFaceToNegativeIndex: new Map(w.interiorFaceToNegativeIndex),
        faceOrigins: new Map(w.faceOrigins),
        cutEdgeOrigins: new Map(w.cutEdgeOrigins),
        primaryToComposed: p2c,
        faceSources: w.faceSources
            ? {
                composedFaceToInputFaceIds: new Map(w.faceSources.composedFaceToInputFaceIds.map(([k, v]) => [k, new Set(v)])),
                inputFaces: new Map(w.faceSources.inputFaces),
            }
            : undefined,
    };
}

/**
 * A mesh from a snapshot, or `null`.
 * @internal
 */
export function decodeMesh(json: unknown | null): HalfEdgeMesh | null {
    if (json === null || json === undefined) return null;
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(json);
    return mesh;
}
