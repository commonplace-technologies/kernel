/**
 * The exact Boolean against a sphere built as eight rational bicubic
 * patches (a revolved half circle, `RevolvedShell.ts`, as the STEP reader
 * builds one), on two OCCT Boolean cases (`tests/boolean`).
 *
 * - A cylinder whose top lies at the sphere's center (`bopcommon_simple`
 *   ZI8, ZI9, ZJ1, ZJ2): the cut round the cylinder is one circle, but it
 *   comes from four patches, so in four pieces each with both ends inside
 *   the wall. Imprinted one at a time they closed into a ring the imprint
 *   read as an island on the wall, which then could not be read
 *   (`surface-unresolved`). The pieces are now joined into the wall's own
 *   circle there, which divides the wall into two bands (`BandRingJoin.ts`).
 * - A box with a corner at the sphere's center (`bcommon_simple` A2, D5,
 *   `bcut_simple` G2): each great circle on a box face is tangent to the
 *   face's far edge at its corner, where the crossing is found only to
 *   ~2e-8, and the edge's chart ended off the corner vertex
 *   (`imprint:invalid`). Its end is now solved again at the vertex, which
 *   lies on both surfaces.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { buildRevolvedShell, trialRevolvedShell, type RevolvedShellSpec } from '../half-edge/RevolvedShell';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadFaceArea } from '../half-edge/FaceAreaCore';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl(), loadFaceArea()]);
}, 120_000);

const T = 120_000;

function sphere(center: Vector3, radius: number, axis: Vector3, refAxis: Vector3): HalfEdgeMesh {
    const spec: RevolvedShellSpec = { center, axis: axis.clone(), refAxis: refAxis.clone(), ring: 0, radius };
    const trial = trialRevolvedShell(spec);
    if (!trial) throw new Error('the sphere did not build');
    const mesh = new HalfEdgeMesh();
    buildRevolvedShell(mesh, spec, trial.reverse);
    return mesh;
}

function run(a: HalfEdgeMesh, b: HalfEdgeMesh, op: 'union' | 'difference' | 'intersection') {
    const res = withOperandWeld([a, b], () => exactBoolean(a, b, op));
    if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
    expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
    // Measured on the exact faces (mass properties), not the tessellation.
    const { volume, area } = computeMassProperties(res.mesh);
    if (volume === null) throw new Error('the result has no volume');
    return { mesh: res.mesh, volume, area };
}

describe('exact Boolean: a cylinder whose top lies at a patched sphere\'s center', () => {
    // Cylinder r 4, z ∈ [0, 8]; sphere r 6 about (0, 0, 8): their common
    // part is π(144 − 40√20 / 3).
    const common = Math.PI * (144 - (40 * Math.sqrt(20)) / 3);
    for (const turn of [0, 90, 180, 270]) {
        it(`sphere turned ${turn}° about the axis: intersection, and the cylinder less the sphere`, () => {
            const th = (turn * Math.PI) / 180;
            const ref = new Vector3(Math.cos(th), Math.sin(th), 0);
            const cyl = () => buildMonogonSolid({ center: new Vector3(0, 0, 0), radius: 4, height: 8 }).mesh;
            const ball = () => sphere(new Vector3(0, 0, 8), 6, new Vector3(0, 0, 1), ref);
            const inter = run(cyl(), ball(), 'intersection');
            // The wall divided into two bands, not a disc on it.
            expect([...inter.mesh.faces.values()].some((f) => f.surface.kind === 'ruled' || f.surface.kind === 'trimmed-rail')).toBe(true);
            expect(Math.abs(inter.volume - common) / common).toBeLessThan(1e-7);
            const diff = run(cyl(), ball(), 'difference');
            const whole = Math.PI * 16 * 8;
            expect(Math.abs(diff.volume - (whole - common)) / whole).toBeLessThan(1e-7);
        }, T);
    }
});

describe('exact Boolean: a box with a corner at a patched sphere\'s center', () => {
    // OCCT bcommon_simple A2: the sphere turned −90° about z, then −45° about y,
    // to the last bit as the STEP reader reads it, and one ulp shorter, as
    // `normalize()` gives. (An exact (0, −1, 0) lands the crossing on the
    // corner.) One ulp shorter, the pole a piece's loop starts at read a
    // different `u` when the loop came back to it, and the loop was taken
    // to wind round the patch, which is not closed (`uvLoop`).
    const axes = [['as read', new Vector3(-0.7071067811865476, 0, 0.7071067811865476)], ['normalized', new Vector3(-1, 0, 1).normalize()]] as const;
    const ref = new Vector3(7.850462293419e-17, -1, 7.850462293419e-17);
    for (const [label, axis] of axes) for (const op of ['intersection', 'difference', 'union'] as const) {
        it(`${label}: ${op}`, () => {
            const box = new HalfEdgeMesh();
            addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
            // Six planes, as the STEP reader builds a box (the builder's
            // side walls are flat rail pairs).
            for (const f of box.faces.values()) f.surface = { kind: 'planar' };
            const ball = sphere(new Vector3(0, 0, 0), 1, axis, ref);
            const res = run(ball, box, op);
            const octant = Math.PI / 6, ballV = (4 * Math.PI) / 3;
            const want = op === 'intersection' ? octant : op === 'difference' ? ballV - octant : ballV + 1 - octant;
            // Sphere 7/8 · 4π outside the box (1/8 inside), three quarter
            // discs 3π/4, the box's six faces 6.
            const shell = op === 'intersection' ? 0.5 * Math.PI : 3.5 * Math.PI;
            const wantArea = shell + (op === 'union' ? 6 - 0.75 * Math.PI : 0.75 * Math.PI);
            // The patch pieces outside the box reach the sphere's poles: the
            // area once left out half a grid cell beside each pole (the fill's
            // pole ear, flat in space but not in (u, v)), the difference and
            // the union ~9e-7 off in volume (`TrimmedPatch.uvTriangles`).
            // The sections are circles in closed form (`SphereTorusForm.ts`):
            // the patches are trimmed by exact arcs, not charts.
            expect(Math.abs(res.volume - want) / want).toBeLessThan(1e-9);
            expect(Math.abs(res.area! - wantArea) / wantArea).toBeLessThan(1e-9);
            expect([...res.mesh.halfEdges.values()].some((h) => h.curve.type === 'patch-intersection')).toBe(false);
        }, T);
    }
});
