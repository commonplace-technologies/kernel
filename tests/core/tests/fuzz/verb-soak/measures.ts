/**
 * The verb fuzzer's measures of what a step left (`VerbFuzzer.ts`): the
 * closed shells of a mesh, the volume they bound by the soup measure, and
 * whether the kernel's own volume agrees with it.
 * @internal
 */
import type { Face, HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { findSolidShells, solidPartOf } from '../../../../../packages/kernel/src/core/half-edge/DisjointShells';
import { computeSignedVolume } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { sortInMeshOrder } from '../../../../../packages/kernel/src/core/half-edge/LocalReach';
import { Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import { soupVolume } from './soupVolume';

/**
 * How far the kernel's volume of a solid may stray from its triangles'
 * (`measureDisagrees`): the soup is chorded at a hundredth of the render
 * sag (`FINE_SOUP`), well under this, so a larger gap is a wrong measure or a surface that is
 * not the face its edges bound.
 */
const MEASURE_REL = 2e-3;

/** The measures' absolute floor, relative to the cube of the solid's box diagonal. */
const MEASURE_FLOOR_REL = 1e-6;


/**
 * Chords at a tenth, then a hundredth, of `FINE_SOUP`'s sag, for a
 * second look when the soup and the kernel disagree. A chord's sag is
 * relative to its curve's size, not the solid's: a sliver a thousandth of
 * its curve's radius thick (an intersection of two cylinders that barely
 * overlap, verb soak seed 8) stays a percent short at `FINE_SOUP`.
 */
const FINER_SOUPS = [{ cap: Infinity, fraction: 0.001 }, { cap: Infinity, fraction: 0.0001 }] as const;

/**
 * The faces of `mesh` in edge-connected shells, each in the mesh's order (never id order).
 * @internal
 */
export function shells(mesh: HalfEdgeMesh): Face[][] {
    const seen = new Set<Face>();
    const out: Face[][] = [];
    for (const start of mesh.faces.values()) {
        if (seen.has(start)) continue;
        const shell: Face[] = [];
        const queue = [start];
        seen.add(start);
        while (queue.length) {
            const f = queue.pop()!;
            shell.push(f);
            // Every loop: a stub standing out of a hole in a wall joins the wall's shell through its inner loop.
            for (const h of mesh.getFaceHalfEdges(f, 'all')) {
                const g = h.twin?.face;
                if (g && !seen.has(g)) { seen.add(g); queue.push(g); }
            }
        }
        out.push(sortInMeshOrder(mesh.faces, shell));
    }
    return out;
}

/**
 * Whether `faces` close a shell: every edge of every loop has a face on its other side.
 * @internal
 */
export const closedShell = (mesh: HalfEdgeMesh, faces: readonly Face[]) =>
    faces.length > 1 && faces.every((f) => mesh.getFaceHalfEdges(f, 'all').every((h) => !!h.twin?.face));

/**
 * `mesh`'s closed shells alone: open geometry beside them bounds nothing. `null` when it holds none.
 * @internal
 */
export function closedPart(mesh: HalfEdgeMesh): HalfEdgeMesh | null {
    if (mesh.faces.size === 0) return null;
    const split = findSolidShells(mesh);
    if (split.solids.length === 0) return null;
    return split.hasSketch ? solidPartOf(mesh, split.solids) : mesh;
}

/**
 * The volume each of `mesh`'s closed shells bounds, by the soup measure.
 * @internal
 */
export function closedShellVolumes(mesh: HalfEdgeMesh): number[] {
    if (mesh.faces.size === 0) return [];
    return findSolidShells(mesh).solids.map((faces) => soupVolume(solidPartOf(mesh, [faces])));
}

/**
 * The volume `mesh`'s closed shells bound, by the soup measure.
 * @internal
 */
export function closedVolume(mesh: HalfEdgeMesh): number {
    const part = closedPart(mesh);
    return part ? soupVolume(part) : 0;
}

/**
 * The kernel's volume of `mesh`'s closed shells against the soup's, when
 * they disagree by more than the render sag can account for (`MEASURE_REL`).
 * @internal
 */
export function measureDisagrees(mesh: HalfEdgeMesh): string | null {
    const part = closedPart(mesh);
    if (!part) return null;
    const kernel = computeSignedVolume(part);
    const soup = soupVolume(part);
    // A slab below the weld (the grid's 1e-12 and 1e-9 offsets make them)
    // is welded shut in the soup: the floor is the volume of the model's
    // box at the weld's relative size.
    let lo = new Vector3(Infinity, Infinity, Infinity);
    let hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of part.vertices.values()) { lo = lo.min(v.position); hi = hi.max(v.position); }
    const floor = MEASURE_FLOOR_REL * hi.distanceTo(lo) ** 3;
    if (Math.abs(kernel - soup) <= Math.max(floor, MEASURE_REL * Math.max(Math.abs(kernel), Math.abs(soup)))) return null;
    let coarse = soup;
    for (const deviation of FINER_SOUPS) {
        const finer = soupVolume(part, deviation);
        const verdict = chordGap(kernel, coarse, finer, floor);
        if (verdict === 'agrees') return null;
        if (verdict === 'diverges') break;
        coarse = finer;
    }
    return `kernel volume ${kernel} but the surface encloses ${soup}`;
}

/**
 * What the soup at a tenth of the sag (`finer`) says of the gap between
 * the kernel's volume and the soup's at the coarser sag (`coarse`). The
 * gap must at least halve (a chord's error falls with its sag, about
 * tenfold here) or it is not the chords': a surface that is not the face
 * its edges bound converges to its own volume, not the kernel's
 * (`'diverges'`). Having halved, `'agrees'` when it is within
 * {@link MEASURE_REL} (or `floor`), else `'closing'`.
 * @internal
 */
export function chordGap(kernel: number, coarse: number, finer: number, floor = 0): 'agrees' | 'closing' | 'diverges' {
    const left = Math.abs(kernel - finer);
    if (left > Math.abs(kernel - coarse) / 2) return 'diverges';
    return left <= Math.max(floor, MEASURE_REL * Math.max(Math.abs(kernel), Math.abs(finer))) ? 'agrees' : 'closing';
}
