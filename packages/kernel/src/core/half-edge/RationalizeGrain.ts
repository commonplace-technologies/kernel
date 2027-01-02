/**
 * ADR-004 Phase 3 — global grain rationalization.
 *
 * Phase 1 (`FlipFaceGrain.ts`) flips one face; Phase 2
 * (`PropagateGrain.ts`) sweeps a seed's grain outward until it meets an
 * ambiguous face. Phase 3 chooses every ruled quad's grain at once: each
 * quad takes one of its two rail pairings (label 0 = as it is, 1 =
 * flipped), and the labeling minimizes
 *
 *     Σ over shared edges e = (i, j)   | θ_i(e) − θ_j(e) |
 *
 * where `θ_f(e) ∈ [0, π/2]` is the angle face `f`'s ruling makes with
 * the line of `e`. The angle is measured against the shared edge, not
 * between the two rulings in space, so folding two panels about their
 * common edge does not change it: two rulings that both cross the edge
 * square (or both run along it) cost nothing whatever the dihedral.
 * Faces the caller pins keep their grain. Every other face pays
 * `TOLERANCES.grainFlipPenalty` to flip, so among equal labelings the
 * one closest to the model as it stands wins.
 *
 * ## Tractability (measured; ADR-004 §Status)
 *
 * The labeling is a binary pairwise energy. A term is submodular when
 * `E00 + E11 ≤ E01 + E10`; with the faces' labels relative to their
 * current grain that holds or fails edge by edge, but the solver is
 * indifferent to how faces are labeled. What decides exactness is
 * whether every cycle of faces crosses an even number of "prefer
 * different" terms (the energy is *balanced*). On a quad mesh whose
 * vertices all have four quads around them (a grid, a torus, a saddle)
 * it is, and one s–t minimum cut is the exact optimum. Round a vertex
 * with three or five quads (a quad sphere's corners) the 90° turn of a
 * pairing does not close, the energy is frustrated, and the problem is
 * a genuine max-cut; QPBO then labels most faces, the rest are
 * enumerated when small and annealed otherwise, against QPBO's bound.
 * See `packages/kernel/src/core/math/BinaryLabeling.ts`.
 *
 * @see ADR-004
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { flipFaceGrain, railsCanBeRulings } from './FlipFaceGrain';
import { facesAroundEdge } from './RadialRingCore';
import { TOLERANCES } from '../math/KernelTolerances';
import {
    solveBinaryLabeling,
    analyzeSubmodularity,
    type BinaryEnergy,
    type BinaryLabelingResult,
    type SubmodularityReport,
} from '../math/BinaryLabeling';
import { hypot3 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * The geometry the labeling reads: per face its two candidate rulings
 * (`rulings[6i..6i+2]` the current one, `[6i+3..6i+5]` the flipped one,
 * unit vectors), and per shared edge the two faces and the edge's unit
 * direction.
 * @internal
 */
export interface GrainFrames {
    readonly faceCount: number;
    readonly rulings: Float64Array;
    readonly pairI: Int32Array;
    readonly pairJ: Int32Array;
    readonly tangents: Float64Array;
    /** 1 where the face keeps its grain. */
    readonly pinned: Uint8Array;
}

/** @internal */
export interface RationalizeGrainOptions {
    /** Faces whose grain stays as it is. Ids that are not ruled quads are ignored. */
    readonly pinnedFaceIds?: ReadonlySet<string>;
}

/** @internal */
export interface RationalizeGrainResult {
    /** Ruled quads the labeling covered. */
    readonly faceIds: readonly string[];
    /** Of those, the ones held at their grain. */
    readonly pinnedFaceIds: ReadonlySet<string>;
    /** Faces this call flipped. */
    readonly flippedFaceIds: ReadonlySet<string>;
    /** Shared edges between two of the faces (pairs counted per edge). */
    readonly sharedEdgeCount: number;
    /** Σ misalignment (radians) over shared edges, before and after. */
    readonly misalignmentBefore: number;
    readonly misalignmentAfter: number;
    /**
     * The solver's lower bound on misalignment + flip penalties: no grain
     * assignment does better. Equal to the reached energy when `optimal`.
     */
    readonly lowerBound: number;
    readonly optimal: boolean;
    readonly method: BinaryLabelingResult['method'];
    /** Faces the roof dual left for the fallback. */
    readonly unlabeledCount: number;
}

/**
 * The four costs of one shared edge, `[E00, E01, E10, E11]`: the
 * difference of the angles the two faces' rulings make with the edge
 * line, for each pair of labels.
 * @internal
 */
export function grainEdgeCosts(
    rulings: Float64Array,
    i: number,
    j: number,
    tx: number,
    ty: number,
    tz: number,
): [number, number, number, number] {
    const angle = (f: number, label: number): number => {
        const o = 6 * f + 3 * label;
        const c = Math.abs(rulings[o] * tx + rulings[o + 1] * ty + rulings[o + 2] * tz);
        return libm.acos(Math.min(1, c));
    };
    const i0 = angle(i, 0), i1 = angle(i, 1), j0 = angle(j, 0), j1 = angle(j, 1);
    return [Math.abs(i0 - j0), Math.abs(i0 - j1), Math.abs(i1 - j0), Math.abs(i1 - j1)];
}

/**
 * The binary energy of a set of grain frames (see the module comment).
 * @internal
 */
export function grainEnergyFromFrames(frames: GrainFrames): BinaryEnergy {
    const n = frames.faceCount;
    const m = frames.pairI.length;
    const unary0 = new Float64Array(n);
    const unary1 = new Float64Array(n).fill(TOLERANCES.grainFlipPenalty);
    const fixed = new Int8Array(n).fill(-1);
    for (let f = 0; f < n; f++) if (frames.pinned[f]) { fixed[f] = 0; unary1[f] = 0; }
    const e00 = new Float64Array(m), e01 = new Float64Array(m), e10 = new Float64Array(m), e11 = new Float64Array(m);
    for (let k = 0; k < m; k++) {
        const t = 3 * k;
        const [a, b, c, d] = grainEdgeCosts(
            frames.rulings, frames.pairI[k], frames.pairJ[k],
            frames.tangents[t], frames.tangents[t + 1], frames.tangents[t + 2],
        );
        e00[k] = a; e01[k] = b; e10[k] = c; e11[k] = d;
    }
    return { nodeCount: n, unary0, unary1, pairI: frames.pairI, pairJ: frames.pairJ, e00, e01, e10, e11, fixed };
}

/**
 * Grain frames of an indexed quad soup — the bench's and the tests' way
 * to reach the same energy without building a half-edge mesh. Quad `q`
 * has corners `quads[4q..4q+3]` in loop order; `railPair[q]` is 0 when
 * its rails are edges 0 and 2 (corner 0→1 and 2→3), 1 for edges 1 and 3.
 * Edges shared by two quads (by corner index) are the pairs.
 * @internal
 */
export function grainFramesFromQuads(
    positions: Float64Array,
    quads: Int32Array,
    railPair: Uint8Array,
    pinned?: Uint8Array,
): GrainFrames {
    const n = quads.length / 4;
    const rulings = new Float64Array(6 * n);
    const mid = (a: number, b: number, axis: number): number => (positions[3 * a + axis] + positions[3 * b + axis]) / 2;
    for (let q = 0; q < n; q++) {
        const c = [quads[4 * q], quads[4 * q + 1], quads[4 * q + 2], quads[4 * q + 3]];
        // Rails at edges 0 and 2: the ruling joins their midpoints.
        const pairings = [
            [[c[0], c[1]], [c[2], c[3]]],
            [[c[1], c[2]], [c[3], c[0]]],
        ];
        for (let label = 0; label < 2; label++) {
            const [[a0, a1], [b0, b1]] = pairings[label === 0 ? railPair[q] : 1 - railPair[q]];
            const o = 6 * q + 3 * label;
            let len = 0;
            for (let axis = 0; axis < 3; axis++) {
                const d = mid(b0, b1, axis) - mid(a0, a1, axis);
                rulings[o + axis] = d;
                len += d * d;
            }
            len = Math.sqrt(len);
            for (let axis = 0; axis < 3; axis++) rulings[o + axis] = len > TOLERANCES.minRulingMagnitude ? rulings[o + axis] / len : 0;
        }
    }
    const edgeOwner = new Map<number, number>();
    const vertexCount = positions.length / 3;
    const pi: number[] = [], pj: number[] = [], tg: number[] = [];
    for (let q = 0; q < n; q++) {
        for (let e = 0; e < 4; e++) {
            const a = quads[4 * q + e], b = quads[4 * q + ((e + 1) % 4)];
            const key = Math.min(a, b) * vertexCount + Math.max(a, b);
            const other = edgeOwner.get(key);
            if (other === undefined) { edgeOwner.set(key, q); continue; }
            if (other === q) continue;
            let tx = positions[3 * b] - positions[3 * a];
            let ty = positions[3 * b + 1] - positions[3 * a + 1];
            let tz = positions[3 * b + 2] - positions[3 * a + 2];
            const len = hypot3(tx, ty, tz);
            if (len <= TOLERANCES.minRulingMagnitude) continue;
            tx /= len; ty /= len; tz /= len;
            pi.push(other); pj.push(q); tg.push(tx, ty, tz);
        }
    }
    return {
        faceCount: n,
        rulings,
        pairI: Int32Array.from(pi),
        pairJ: Int32Array.from(pj),
        tangents: Float64Array.from(tg),
        pinned: pinned ?? new Uint8Array(n),
    };
}

/** The ruled quads of a mesh whose rails are an opposite pair of its outer loop. */
function eligibleQuad(mesh: HalfEdgeMesh, face: Face): HalfEdge[] | null {
    const s = face.surface;
    if (s.kind !== 'ruled') return null;
    const edges = mesh.getFaceHalfEdges(face);
    if (edges.length !== 4) return null;
    const a = edges.indexOf(s.railA), b = edges.indexOf(s.railB);
    if (a < 0 || b < 0 || (a + 2) % 4 !== b) return null;
    return edges;
}

function writeMidpoint(he: HalfEdge, out: Vector3): Vector3 | null {
    const origin = he.twin?.vertex?.position;
    const dest = he.vertex?.position;
    if (!origin || !dest) return null;
    return out.addVectors(origin, dest).multiplyScalar(0.5);
}

interface MeshFrames {
    frames: GrainFrames;
    faces: Face[];
}

/**
 * Grain frames of every eligible ruled quad of a mesh.
 * @internal
 */
export function grainFramesFromMesh(mesh: HalfEdgeMesh, pinnedFaceIds?: ReadonlySet<string>): MeshFrames {
    const faces: Face[] = [];
    const loops: HalfEdge[][] = [];
    const rulingList: number[] = [];
    const mA = new Vector3(), mB = new Vector3(), d = new Vector3();
    for (const face of mesh.faces.values()) {
        const edges = eligibleQuad(mesh, face);
        if (!edges) continue;
        const s = face.surface;
        if (s.kind !== 'ruled') continue;
        const current = edges.indexOf(s.railA) % 2;
        const r: number[] = [];
        for (const pairStart of [current, 1 - current]) {
            if (!writeMidpoint(edges[pairStart], mA) || !writeMidpoint(edges[pairStart + 2], mB)) break;
            d.subVectors(mB, mA);
            const len = d.length();
            if (len <= TOLERANCES.minRulingMagnitude) break;
            d.divideScalar(len);
            r.push(d.x, d.y, d.z);
        }
        if (r.length !== 6) continue;
        faces.push(face);
        loops.push(edges);
        rulingList.push(...r);
    }
    const index = new Map<Face, number>();
    faces.forEach((f, i) => index.set(f, i));
    const pi: number[] = [], pj: number[] = [], tg: number[] = [];
    const t = new Vector3();
    loops.forEach((loop, i) => {
        for (const he of loop) {
            const origin = he.twin?.vertex?.position;
            const dest = he.vertex?.position;
            if (!origin || !dest) continue;
            t.subVectors(dest, origin);
            const len = t.length();
            if (len <= TOLERANCES.minRulingMagnitude) continue;
            t.divideScalar(len);
            for (const across of facesAroundEdge(he)) {
                const j = index.get(across);
                // Each use of the edge once: from the lower-indexed face.
                if (j === undefined || j <= i) continue;
                pi.push(i); pj.push(j); tg.push(t.x, t.y, t.z);
            }
        }
    });
    const pinned = new Uint8Array(faces.length);
    // A face whose rails are curved has one grain only (`railsCanBeRulings`): held as it is.
    faces.forEach((f, i) => { if (pinnedFaceIds?.has(f.id) || !railsCanBeRulings(f)) pinned[i] = 1; });
    return {
        faces,
        frames: {
            faceCount: faces.length,
            rulings: Float64Array.from(rulingList),
            pairI: Int32Array.from(pi),
            pairJ: Int32Array.from(pj),
            tangents: Float64Array.from(tg),
            pinned,
        },
    };
}

/** Σ over pairs of the pairwise cost of a labeling (no flip penalty). */
function misalignment(energy: BinaryEnergy, labels: Uint8Array): number {
    let e = 0;
    for (let k = 0; k < energy.pairI.length; k++) {
        const a = labels[energy.pairI[k]], b = labels[energy.pairJ[k]];
        e += a ? (b ? energy.e11[k] : energy.e10[k]) : (b ? energy.e01[k] : energy.e00[k]);
    }
    return e;
}

/**
 * How tractable a mesh's grain labeling is: see
 * {@link analyzeSubmodularity}. Zero frustrated cycles ⇔ one min cut
 * is exact.
 * @internal
 */
export function grainTractability(frames: GrainFrames): SubmodularityReport {
    return analyzeSubmodularity(grainEnergyFromFrames(frames));
}

/**
 * Choose every ruled quad's grain at once, minimizing the misalignment
 * of rulings across shared edges with the pinned faces held. Mutates
 * the mesh (through `flipFaceGrain`); flips nothing when the grain is
 * already optimal.
 * @internal
 */
export function rationalizeGrain(mesh: HalfEdgeMesh, options?: RationalizeGrainOptions): RationalizeGrainResult {
    const { faces, frames } = grainFramesFromMesh(mesh, options?.pinnedFaceIds);
    const energy = grainEnergyFromFrames(frames);
    const result = solveBinaryLabeling(energy);
    const before = misalignment(energy, new Uint8Array(faces.length));
    const pinnedFaceIds = new Set<string>();
    const flippedFaceIds = new Set<string>();
    faces.forEach((face, i) => {
        if (frames.pinned[i]) { pinnedFaceIds.add(face.id); return; }
        if (result.labels[i] !== 1) return;
        if (flipFaceGrain(mesh, new Set([face.id])).flippedFaceCount === 1) flippedFaceIds.add(face.id);
    });
    return {
        faceIds: faces.map(f => f.id),
        pinnedFaceIds,
        flippedFaceIds,
        sharedEdgeCount: frames.pairI.length,
        misalignmentBefore: before,
        misalignmentAfter: misalignment(energy, result.labels),
        lowerBound: result.lowerBound,
        optimal: result.optimal,
        method: result.method,
        unlabeledCount: result.unlabeledCount,
    };
}
