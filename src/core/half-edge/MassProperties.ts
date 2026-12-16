/**
 * Mass properties of the model, or of a set of its faces: surface area
 * and its centroid, enclosed volume, centroid, inertia tensor and
 * principal axes, per shell and in total.
 *
 * Every number is measured on the faces' own surfaces: each face hands its
 * moments (`SurfaceMoments.ts`) from the same routes as its area and the
 * volume readout (`FaceArea.computeFaceMoments`), so a curved solid's
 * inertia is as exact as its volume: to rounding on a revolve, to the
 * trims' extrapolated chords on a Boolean's pieces. Volume integrals are
 * turned into surface integrals by the divergence theorem, which needs a
 * closed shell; an open shell reports only its area properties.
 *
 * A shell is a set of faces joined across their edges, holes included (a
 * decal or a window pane belongs to its host's shell). Volumes are signed
 * by the faces' fronts: a shell facing out is positive, one facing in (a
 * void inside a solid, or a solid turned inside out) negative, so the
 * total of a solid and its voids is the material's.
 *
 * Inertia is for a uniform `density` (default 1) about the centroid, the
 * tensor `I = ∭ (|r|² 𝟙 − r rᵀ) ρ dV` with `r` from the centroid: its
 * diagonal holds the moments about the axes and its off-diagonal the
 * negated products of inertia. Area inertia is the same for a sheet of
 * unit areal density on the surface. Off the first-paint path, with
 * `FaceArea` (`MassPropertiesCore.ts` is its seam).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { computeFaceMoments } from './FaceArea';
import {
    M_AREA, M_AREA_P, M_AREA_PP, M_Q, M_QP, M_QPP, axpyMoments, newMoments, type SurfaceMoments,
} from './SurfaceMoments';
import type { Point3 } from './KernelQuery';

/**
 * The old name of {@link Point3} here.
 * @internal
 */
export type Vec3 = Point3;
/**
 * A symmetric 3 × 3 tensor, row by row.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Tensor3 = readonly [Point3, Point3, Point3];

/**
 * A tensor's principal moments, ascending, and their unit axes (a
 * right-handed frame).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PrincipalMoments {
    /** The principal moments, ascending. */
    readonly moments: Point3;
    /** The unit axis of each moment, in the same order: a right-handed frame. */
    readonly axes: Tensor3;
}

/**
 * Mass properties of one shell, or of several together.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MassPropertiesRecord {
    /** The faces measured. */
    readonly faceIds: readonly string[];
    /** Every edge of the faces has a face on both sides, so they bound a volume. */
    readonly closed: boolean;
    /** Surface area, holes excluded. */
    readonly area: number;
    /** Centroid of the surface; `null` when it has no area. */
    readonly areaCentroid: Point3 | null;
    /** Inertia of a unit-areal-density sheet on the surface, about {@link areaCentroid}. */
    readonly areaInertia: Tensor3 | null;
    /** Enclosed volume, signed by the faces' fronts; `null` when not closed. */
    readonly volume: number | null;
    /** `density × volume`; `null` when not closed. */
    readonly mass: number | null;
    /** Centroid of the volume; `null` when not closed or of no volume. */
    readonly centroid: Point3 | null;
    /** Inertia tensor about {@link centroid}; `null` with it. */
    readonly inertia: Tensor3 | null;
    /** {@link inertia}'s principal moments and axes; `null` with it. */
    readonly principal: PrincipalMoments | null;
}

/**
 * The whole result: each shell, and their total.
 * @internal
 */
export interface MassPropertiesResult extends MassPropertiesRecord {
    /** The shells, largest area first. The total's volume, centroid and
     * inertia sum the closed shells; it is `closed` when every shell is. */
    readonly shells: readonly MassPropertiesRecord[];
}

/**
 * Which faces mass properties measure.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MassPropertiesOptions {
    /** The faces to measure (unknown ids are skipped); every face by default. */
    readonly faceIds?: readonly string[];
    /** Uniform density for the mass and the inertia; 1 by default. */
    readonly density?: number;
}

/** Raw sums of one shell, about its own origin. */
interface ShellSums {
    faces: Face[];
    closed: boolean;
    origin: Vector3;
    m: SurfaceMoments;
}

/**
 * Mass properties of `mesh`'s faces (or of `options.faceIds`), per shell
 * and in total. Never throws.
 * @internal
 */
export function computeMassProperties(mesh: HalfEdgeMesh, options: MassPropertiesOptions = {}): MassPropertiesResult {
    const density = options.density ?? 1;
    const faces = options.faceIds
        ? options.faceIds.map((id) => mesh.faces.get(id)).filter((f): f is Face => !!f)
        : [...mesh.faces.values()];
    const shells = shellsOf(mesh, faces).map((group) => shellSums(mesh, group));
    const records = shells.map((s) => record(s, density)).sort((a, b) => b.area - a.area);
    return { ...total(shells, density), shells: records };
}

/**
 * The faces of `faces` grouped into shells: joined across any loop's edges.
 * Through `twin` only, not the radial ring: under ADR-110 D5 / D7 a shell
 * is a cover component (each use of an edge is its own twin pair), so a
 * fin on a box edge is an open sheet beside the closed box
 * (`MassProperties.radial.test.ts`).
 */
function shellsOf(mesh: HalfEdgeMesh, faces: readonly Face[]): Face[][] {
    const inSet = new Set(faces);
    const seen = new Set<Face>();
    const out: Face[][] = [];
    for (const seed of faces) {
        if (seen.has(seed)) continue;
        const group: Face[] = [];
        const stack = [seed];
        seen.add(seed);
        while (stack.length > 0) {
            const f = stack.pop()!;
            group.push(f);
            for (const he of mesh.walkFaceLoop(f, { loop: 'all', site: 'MassProperties.shellsOf' })) {
                const g = he.twin?.face;
                if (g && inSet.has(g) && !seen.has(g)) {
                    seen.add(g);
                    stack.push(g);
                }
            }
        }
        out.push(group);
    }
    return out;
}

function shellSums(mesh: HalfEdgeMesh, faces: Face[]): ShellSums {
    const inSet = new Set(faces);
    let closed = true;
    const lo = new Vector3(Infinity, Infinity, Infinity);
    const hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const f of faces) {
        for (const he of mesh.walkFaceLoop(f, { loop: 'all', site: 'MassProperties.shellSums' })) {
            lo.min(he.vertex.position);
            hi.max(he.vertex.position);
            const g = he.twin?.face;
            if (!g || !inSet.has(g)) closed = false;
        }
    }
    // Any origin gives the same result; one inside the shell's box keeps
    // the sums small at building scale.
    const origin = lo.x <= hi.x ? lo.clone().add(hi).multiplyScalar(0.5) : new Vector3();
    const m = newMoments();
    for (const f of faces) axpyMoments(m, 1, computeFaceMoments(mesh, f, origin));
    return { faces, closed, origin, m };
}

/** Volume, first moment and second moments (about the origin) of the solid. */
interface Solid { v: number; first: Vector3; second: number[] }

const solidOf = (m: SurfaceMoments): Solid => ({
    v: m[M_Q] / 3,
    first: new Vector3(m[M_QP], m[M_QP + 1], m[M_QP + 2]).divideScalar(4),
    second: [0, 1, 2, 3, 4, 5].map((i) => m[M_QPP + i] / 5),
});

const sheetOf = (m: SurfaceMoments): Solid => ({
    v: m[M_AREA],
    first: new Vector3(m[M_AREA_P], m[M_AREA_P + 1], m[M_AREA_P + 2]),
    second: [0, 1, 2, 3, 4, 5].map((i) => m[M_AREA_PP + i]),
});

/** Second moments `[xx, yy, zz, xy, yz, zx]` about `c` (from the origin) by the parallel axis theorem. */
function centralSecond(s: Solid, c: Vector3): number[] {
    const [xx, yy, zz, xy, yz, zx] = s.second;
    return [
        xx - s.v * c.x * c.x, yy - s.v * c.y * c.y, zz - s.v * c.z * c.z,
        xy - s.v * c.x * c.y, yz - s.v * c.y * c.z, zx - s.v * c.z * c.x,
    ];
}

/** `tr(J)·𝟙 − J` for central second moments `J`, scaled by `k`. */
function inertiaOf(j: readonly number[], k: number): Tensor3 {
    const [xx, yy, zz, xy, yz, zx] = j.map((x) => x * k);
    return [
        [yy + zz, -xy, -zx],
        [-xy, xx + zz, -yz],
        [-zx, -yz, xx + yy],
    ];
}

const tuple = (v: Vector3): Point3 => [v.x, v.y, v.z];

function record(s: ShellSums, density: number): MassPropertiesRecord {
    const sheet = sheetOf(s.m);
    const solid = s.closed ? solidOf(s.m) : null;
    return assemble(s.faces.map((f) => f.id), s.closed, [{ sheet, solid, origin: s.origin }], density);
}

function total(shells: ShellSums[], density: number): MassPropertiesRecord {
    return assemble(
        shells.flatMap((s) => s.faces.map((f) => f.id)),
        shells.length > 0 && shells.every((s) => s.closed),
        shells.map((s) => ({ sheet: sheetOf(s.m), solid: s.closed ? solidOf(s.m) : null, origin: s.origin })),
        density,
        shells.length > 0 && shells.some((s) => s.closed),
    );
}

/**
 * Combine parts (each about its own origin) into one record: centroids by
 * their weights, second moments moved to the common centroid.
 */
function assemble(
    faceIds: string[], closed: boolean, parts: { sheet: Solid; solid: Solid | null; origin: Vector3 }[], density: number,
    anyClosed = closed,
): MassPropertiesRecord {
    const combine = (pick: (p: (typeof parts)[number]) => Solid | null): { w: number; c: Vector3 | null; j: number[] | null } => {
        const items = parts.map((p) => ({ s: pick(p), o: p.origin })).filter((x): x is { s: Solid; o: Vector3 } => !!x.s);
        const w = items.reduce((t, x) => t + x.s.v, 0);
        if (!(w !== 0) || !Number.isFinite(w)) return { w, c: null, j: null };
        const c = new Vector3();
        for (const { s, o } of items) c.addScaledVector(o, s.v).add(s.first);
        c.divideScalar(w);
        const j = [0, 0, 0, 0, 0, 0];
        for (const { s, o } of items) {
            const jc = centralSecond(s, s.first.clone().divideScalar(s.v));
            const d = o.clone().addScaledVector(s.first, 1 / s.v).sub(c);
            const shift = [d.x * d.x, d.y * d.y, d.z * d.z, d.x * d.y, d.y * d.z, d.z * d.x];
            for (let i = 0; i < 6; i++) j[i] += jc[i] + s.v * shift[i];
        }
        return { w, c, j };
    };
    const sheet = combine((p) => p.sheet);
    const solid = anyClosed ? combine((p) => p.solid) : null;
    const inertia = solid?.j ? inertiaOf(solid.j, density) : null;
    return {
        faceIds,
        closed,
        area: sheet.w,
        areaCentroid: sheet.c ? tuple(sheet.c) : null,
        areaInertia: sheet.j ? inertiaOf(sheet.j, 1) : null,
        volume: solid ? solid.w : null,
        mass: solid ? solid.w * density : null,
        centroid: solid?.c ? tuple(solid.c) : null,
        inertia,
        principal: inertia ? principalMoments(inertia) : null,
    };
}

/** Sweeps of the cyclic Jacobi method; it converges quadratically, so a
 * 3 × 3 tensor is diagonal to rounding in a handful. */
const JACOBI_SWEEPS = 32;

/**
 * The eigenvalues (ascending) and unit eigenvectors of a symmetric 3 × 3
 * tensor, by cyclic Jacobi rotations; the axes form a right-handed frame.
 * @internal
 */
export function principalMoments(t: Tensor3): PrincipalMoments {
    const a = t.map((r) => [...r]);
    const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let sweep = 0; sweep < JACOBI_SWEEPS; sweep++) {
        if (a[0][1] === 0 && a[1][2] === 0 && a[0][2] === 0) break;
        for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
            const apq = a[p][q];
            if (apq === 0) continue;
            const theta = (a[q][q] - a[p][p]) / (2 * apq);
            const tn = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
            const c = 1 / Math.sqrt(tn * tn + 1);
            const s = tn * c;
            // An entry below the diagonals' rounding has converged.
            const g = 100 * Math.abs(apq);
            if (Math.abs(a[p][p]) + g === Math.abs(a[p][p]) && Math.abs(a[q][q]) + g === Math.abs(a[q][q])) {
                a[p][q] = a[q][p] = 0;
                continue;
            }
            for (let k = 0; k < 3; k++) {
                const akp = a[k][p], akq = a[k][q];
                a[k][p] = c * akp - s * akq;
                a[k][q] = s * akp + c * akq;
            }
            for (let k = 0; k < 3; k++) {
                const apk = a[p][k], aqk = a[q][k];
                a[p][k] = c * apk - s * aqk;
                a[q][k] = s * apk + c * aqk;
            }
            a[p][q] = a[q][p] = 0;
            for (let k = 0; k < 3; k++) {
                const vkp = v[k][p], vkq = v[k][q];
                v[k][p] = c * vkp - s * vkq;
                v[k][q] = s * vkp + c * vkq;
            }
        }
    }
    const order = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
    const axis = (i: number) => new Vector3(v[0][i], v[1][i], v[2][i]).normalize();
    const e0 = axis(order[0]), e1 = axis(order[1]);
    const e2 = new Vector3().crossVectors(e0, e1);
    return {
        moments: [a[order[0]][order[0]], a[order[1]][order[1]], a[order[2]][order[2]]],
        axes: [tuple(e0), tuple(e1), tuple(e2)],
    };
}
