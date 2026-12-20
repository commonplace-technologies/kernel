/**
 * A grid-kind face's cell triangles for the Boolean (`pushGridPatchFace`),
 * and a trimmed-rail face's column triangles for the emitter
 * (`FaceSamplers.ts`), with no chord between two samples of its rim with
 * one face: the flip itself is {@link flipRimChords}
 * (`half-edge/GridRimChordFlip.ts`), which the render / compose emitter
 * runs too.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { gridTriangles, type PlacedGridLoops } from './TrimmedPatch';
import { flipRimChords } from './GridRimChordFlip';
import type { UvPoint } from '../math/RuledStripTrim';

export { flipRimChords };

type Tri = [UvPoint, UvPoint, UvPoint];

const keyOf = (p: UvPoint): string => `${p[0]}|${p[1]}`;

/**
 * {@link gridTriangles} of a face placed from `loops`, with its rim
 * chords flipped away ({@link trianglesWithoutRimChords}).
 * @internal
 */
export function gridTrianglesWithoutRimChords(
    placed: PlacedGridLoops<Vector3>,
    loops: readonly (readonly HalfEdge[])[],
    polylineOf: (he: HalfEdge) => readonly Vector3[],
    uGrid: readonly number[],
    vGrid: readonly number[],
): Tri[] {
    return trianglesWithoutRimChords(gridTriangles(placed, uGrid, vGrid), placed.sampleAt, loops, polylineOf, uGrid, vGrid);
}

/**
 * `tris`, a face's triangles in `(u, v)` placed from `loops`, with its rim
 * chords flipped away ({@link flipRimChords}). `sampleAt` maps a ring
 * point (`"u|v"`) to the sample it was placed from; a ring point's rims
 * are the faces across the edges whose samples (`polylineOf`) hold it,
 * read by position (a corner is on two). `accept` may refuse a flip the
 * surface's own geometry rules out.
 * @internal
 */
export function trianglesWithoutRimChords(
    tris: readonly Tri[],
    sampleAt: ReadonlyMap<string, Vector3>,
    loops: readonly (readonly HalfEdge[])[],
    polylineOf: (he: HalfEdge) => readonly Vector3[],
    uGrid: readonly number[],
    vGrid: readonly number[],
    accept?: (was: readonly [Tri, Tri], next: readonly [Tri, Tri]) => boolean,
): Tri[] {
    const at = (p: Vector3) => `${p.x}|${p.y}|${p.z}`;
    const rims = new Map<string, unknown[]>();
    for (const loop of loops) {
        for (const he of loop) {
            for (const p of polylineOf(he)) {
                const list = rims.get(at(p)) ?? [];
                list.push(he.twin?.face ?? he);
                rims.set(at(p), list);
            }
        }
    }
    const rimsOf = (uv: UvPoint) => {
        const s = sampleAt.get(keyOf(uv));
        return s && rims.get(at(s));
    };
    return flipRimChords(tris, rimsOf, uGrid, vGrid, accept);
}
