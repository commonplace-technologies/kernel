/**
 * Volume and area of an imported shell read off its viewport fill when
 * that is enough to decide: which way a closed shell faces, and whether
 * it is thick enough to keep. The exact measure (`momentVolumeAndArea`,
 * each face's moments on its own surface) costs over a third of a STEP
 * read on curved parts; the fill is the triangles the viewport draws
 * anyway, within their chord deviation of the faces. Where the fill's
 * volume is too small a share of its unsigned sum to trust its sign, the
 * exact measure decides.
 */
import type { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { faceFillTriangles } from '../../half-edge/FaceFillTriangles';
import { isMeshClosed } from '../../half-edge/MeshClosure';
import { validateMesh } from '../../half-edge/MeshValidator';
import { TOLERANCES } from '../../math/KernelTolerances';
import { cornerBoxCenter, momentVolumeAndArea } from '../../half-edge/ShellVolume';
import { IMPORT_FILL_SIGN_SHARE, IMPORT_THIN_REL } from '../../math/tolerances/io';
import { hypot3 } from '../../math/hypot';
import type { BuiltDefinition } from './buildFromImportIR';
import { maxOf } from '../../lists';

/**
 * A shell's volume and area, `exact` when measured on its faces' own surfaces.
 * @internal
 */
export interface ImportShellMeasure {
    volume: number;
    area: number;
    exact: boolean;
}

/**
 * `mesh`'s volume and area summed on its faces' fill triangles about the
 * center of its corners' box, with the sum of the triangles' unsigned
 * volumes; null when a face has no fill.
 */
function fillMeasure(mesh: HalfEdgeMesh): { volume: number; unsigned: number; area: number } | null {
    const o = cornerBoxCenter(mesh);
    let q = 0, u = 0, area = 0;
    for (const face of mesh.faces.values()) {
        const t = faceFillTriangles(mesh, face);
        if (!t || t.length < 9) return null;
        for (let i = 0; i + 8 < t.length; i += 9) {
            const ax = t[i] - o.x, ay = t[i + 1] - o.y, az = t[i + 2] - o.z;
            const bx = t[i + 3] - o.x - ax, by = t[i + 4] - o.y - ay, bz = t[i + 5] - o.z - az;
            const cx = t[i + 6] - o.x - ax, cy = t[i + 7] - o.y - ay, cz = t[i + 8] - o.z - az;
            const nx = by * cz - bz * cy, ny = bz * cx - bx * cz, nz = bx * cy - by * cx;
            const v = (ax * nx + ay * ny + az * nz) / 6;
            q += v;
            u += Math.abs(v);
            area += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
        }
    }
    return { volume: q, unsigned: u, area };
}

/**
 * A closed shell's signed volume and area: from its fill when the fill's
 * volume is at least {@link IMPORT_FILL_SIGN_SHARE} of its unsigned sum
 * (its sign then the exact sign, its size within the fill's chord
 * deviation) and, given `thickAbove`, the fill's mean thickness (twice
 * the volume over the area) is above it; else measured exactly. A caller
 * that needs the exact figure calls `momentVolumeAndArea` itself.
 * @internal
 */
export function importShellMeasure(mesh: HalfEdgeMesh, thickAbove = 0): ImportShellMeasure {
    let fill: ReturnType<typeof fillMeasure> = null;
    try {
        fill = fillMeasure(mesh);
    } catch {
        fill = null;
    }
    if (fill && Math.abs(fill.volume) >= IMPORT_FILL_SIGN_SHARE * fill.unsigned && (2 * Math.abs(fill.volume)) / fill.area > thickAbove) {
        return { volume: fill.volume, area: fill.area, exact: false };
    }
    return { ...momentVolumeAndArea(mesh), exact: true };
}

/**
 * `validateMesh` on a definition built with its shells, rule 10 (a closed
 * mesh's signed volume is positive) measured by {@link importShellMeasure}:
 * the fill's sign where it is sure, the exact volume where it is not.
 * @internal
 */
export function validateImportShells(mesh: HalfEdgeMesh, expectClosed: boolean): string[] {
    const errors = validateMesh(mesh, undefined, { expectClosed });
    if (mesh.faces.size === 0 || !isMeshClosed(mesh)) return errors;
    const volume = importShellMeasure(mesh).volume;
    if (volume < -TOLERANCES.signedVolume) {
        errors.push(`Mesh: signed volume is ${volume.toFixed(6)} (expected positive for sign='+1') — likely full-shell inversion`);
    }
    return errors;
}

/**
 * Parts built closed whose mean thickness (twice the volume over the area)
 * is under {@link IMPORT_THIN_REL} of the largest part's diagonal enclose
 * nothing at the kernel's linear tolerance: refused, not brought in as a
 * solid of no volume that a Boolean then fails on.
 * @internal
 */
export function withoutHollow(built: BuiltDefinition[]): BuiltDefinition[] {
    const size = Math.max(0, maxOf(built.map((b) => (b.mesh && b.mesh.vertices.size ? boxDiagonal(b.mesh) : 0))));
    return built.map((b) => keptUnlessHollow(b, size));
}

/**
 * {@link withoutHollow} on one part, `size` the largest part's diagonal in meters.
 * @internal
 */
export function keptUnlessHollow(b: BuiltDefinition, size: number): BuiltDefinition {
    if (b.status !== 'built' || !b.mesh || b.open || b.mesh.faces.size === 0) return b;
    const { volume, area } = importShellMeasure(b.mesh, 2 * IMPORT_THIN_REL * size);
    const thick = area > 0 ? (2 * Math.abs(volume)) / area : 0;
    if (thick > IMPORT_THIN_REL * size) return b;
    const { mesh: _, ...rest } = b;
    return { ...rest, status: 'refused', reason: 'validator', detail: /* internal */ `its faces enclose no volume: ${thick.toExponential(2)} m thick on average, under the linear tolerance of a ${size.toExponential(2)} m model` };
}

/**
 * The diagonal of the box around `mesh`'s vertices.
 * @internal
 */
export function boxDiagonal(mesh: HalfEdgeMesh): number {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const v of mesh.vertices.values()) {
        const p = [v.position.x, v.position.y, v.position.z];
        for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); }
    }
    return hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}
