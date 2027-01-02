/**
 * `write3dm`: kernel bodies as a Rhino `.3dm` file. Each written Brep
 * must be one openNURBS takes as valid (its topology, geometry,
 * tolerances and flags), close where the body closes, face outward, and
 * read back (`read3dm`) as the same solid: the same volume, every face on
 * an exact surface.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HalfEdgeMesh, modelOf, type PlacedModel } from '@commonplace-technologies/kernel/internal';
import { Vector3 } from '../../kernel/src/core/math/linear';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../../kernel/src/core/half-edge/CuboidBuilder';
import { revolve, revolveSweepOfDegrees } from '../../kernel/src/core/half-edge/RevolveCompose';
import { handFace } from '../../kernel/src/core/math/CurveSurfaceIntersection.testutil';
import { computeFaceFlux } from '../../kernel/src/core/half-edge/FaceArea';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';
import { markFaceSources } from '../../kernel/src/core/half-edge/FaceSource';
import { loadDevelopedArcEvaluator } from '../../kernel/src/core/half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../../kernel/src/core/half-edge/HostPatchCore';
import { loadRadialRing } from '../../kernel/src/core/half-edge/RadialRingCore';
import { buildBrepShell, isBrepShellRefusal } from '../../kernel/src/core/half-edge/BrepShellBuilder';
import type { EdgeCurve } from '../../kernel/src/core/half-edge/EdgeCurve';
import { generalBump, generalBumpPoint } from '../../kernel/src/core/half-edge/TrimmedGeneralNurbsFace.testutil';
import { lineTrim } from '../../kernel/src/core/half-edge/TrimmedNurbsFace.testutil';
import { read3dm, write3dm } from './index';
import { loadRhino3dm } from './rhino3dmLoad';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadRadialRing()]);
});

/** A closed mesh's volume by the divergence theorem over the kernel's own faces. */
function volume(mesh: HalfEdgeMesh): number {
    const o = new Vector3();
    let v = 0;
    for (const f of mesh.faces.values()) if (f.outerLoop) v += computeFaceFlux(mesh, f, o);
    return v / 3;
}

function box(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 2, 3) });
    return m;
}

function cylinder(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face } = mesh.makeCircleEdge(new Vector3(), 1, new Vector3(0, 0, 1));
    const twin = face.outerLoop!.twin!;
    mesh.extrudeFace(face, 2);
    closeBottomFromNullFaceLoop(mesh, twin);
    return mesh;
}

/** A polygon in the xz plane (x, z pairs) turned once about z. */
function turned(pts: readonly (readonly [number, number])[]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const face = handFace(mesh, pts.map(([x, z]) => new Vector3(x, 0, z)), () => ({ kind: 'planar' }));
    revolve(mesh, { kind: 'face', face }, { origin: new Vector3(), direction: new Vector3(0, 0, 1) }, revolveSweepOfDegrees(360));
    return mesh;
}

const MIRROR = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1];

/** Each Brep in the file as openNURBS sees it. */
async function brepsIn(bytes: Uint8Array): Promise<{ valid: boolean; solid: boolean; outward: boolean; faces: number }[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- rhino3dm's runtime objects
    const rh: any = await loadRhino3dm();
    const file = rh.File3dm.fromByteArray(bytes);
    const out = [];
    for (const o of file.objects) {
        const g = o.geometry;
        if (g.constructor.name !== 'Brep') continue;
        const orientation = g.solidOrientation?.value ?? g.solidOrientation;
        out.push({ valid: g.isValid, solid: g.isSolid, outward: orientation === 2 || !g.isSolid, faces: g.faces.count });
    }
    return out;
}

describe('write3dm: solids', () => {
    const cases: [string, () => HalfEdgeMesh, number, number[]?][] = [
        ['a box', box, 6],
        ['a mirrored box', box, 6, MIRROR],
        ['a cylinder', cylinder, 2 * Math.PI],
        ['a mirrored cylinder', cylinder, 2 * Math.PI, MIRROR],
        // π ∫₀¹ ((2 − z/2)² − 1) dz: a cylinder inside, a cone outside, two flat rings.
        ['a frustum ring', () => turned([[1, 1], [1.5, 1], [2, 0], [1, 0]]), Math.PI * ((8 - 1.5 ** 3) / 1.5 - 1)],
        // A cone's apex is a pole of its surface: the trims meet it through a singular trim.
        ['a cone', () => turned([[0, 1], [1, 0], [0, 0]]), Math.PI / 3],
        ['a mirrored cone', () => turned([[0, 1], [1, 0], [0, 0]]), Math.PI / 3, MIRROR],
        ['a double cone (two poles)', () => turned([[0, 1], [1, 0], [0, -1]]), (2 * Math.PI) / 3],
    ];
    for (const [name, make, expected, matrix] of cases) {
        it(`${name} is a valid closed Brep, facing out, and reads back with its volume`, async () => {
            const mesh = make();
            const written = await write3dm([{ model: modelOf(mesh), ...(matrix ? { matrix } : {}) }]);
            expect(written.ok).toBe(true);
            const breps = await brepsIn(written.bytes);
            expect(breps).toHaveLength(1);
            expect(breps[0]).toMatchObject({ valid: true, solid: true, outward: true, faces: mesh.faces.size });
            expect(written.ledger.filter((e) => e.effect === 'lost')).toEqual([]);
            const back = await read3dm(written.bytes);
            if (!back.ok) throw new Error(back.error.message);
            expect(back.unit).toBe('mm');
            expect(back.bodies).toHaveLength(1);
            expect(back.bodies[0].open).toBe(false);
            expect(back.stats.facets).toBe(0);
            expect(volume(meshOf(back.bodies[0].model))).toBeCloseTo(expected, 9);
        }, 60_000);
    }

    it('writes in the unit asked for, and says so', async () => {
        const written = await write3dm([{ model: modelOf(box()) }], { units: 'in' });
        const back = await read3dm(written.bytes);
        if (!back.ok) throw new Error(back.error.message);
        expect(back.unit).toBe('in');
        // Read back in meters, as every reader gives a model.
        expect(volume(meshOf(back.bodies[0].model))).toBeCloseTo(6, 9);
        expect(written.ledger.some((e) => e.subject === 'units' && /inches/.test(e.detail))).toBe(true);
    }, 60_000);

    it('writes each set of joined faces as a Brep of its own, placed', async () => {
        const models: PlacedModel[] = [
            { model: modelOf(box()) },
            { model: modelOf(cylinder()), matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1] },
        ];
        const written = await write3dm(models);
        const breps = await brepsIn(written.bytes);
        expect(breps.map((b) => b.faces).sort()).toEqual([3, 6]);
        expect(breps.every((b) => b.valid && b.solid)).toBe(true);
    }, 60_000);

    it('writes the facets of a triangle mesh read in as a Rhino mesh', async () => {
        const mesh = box();
        markFaceSources(mesh, { kind: 'faceted' });
        const written = await write3dm([{ model: modelOf(mesh) }]);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- rhino3dm's runtime objects
        const rh: any = await loadRhino3dm();
        const kinds = [...rh.File3dm.fromByteArray(written.bytes).objects].map((o: { geometry: { constructor: { name: string } } }) => o.geometry.constructor.name);
        expect(kinds).toEqual(['Mesh']);
        expect(written.ledger.find((e) => e.subject === 'faces')).toMatchObject({ effect: 'changed', count: 6 });
        const back = await read3dm(written.bytes);
        if (!back.ok) throw new Error(back.error.message);
        expect(volume(meshOf(back.bodies[0].model))).toBeCloseTo(6, 9);
    }, 60_000);
});

describe('write3dm: .3dm files read and written again', () => {
    const dir = fileURLToPath(new URL('../../../test-models/cases/files/3dm/', import.meta.url));
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.3dm')).sort()) {
        it(`${name}: every body comes back, as exact as it went out, with its volume`, async () => {
            const first = await read3dm(new Uint8Array(readFileSync(dir + name)));
            if (!first.ok) throw new Error(first.error.message);
            const written = await write3dm(first.bodies, { units: first.unit as 'mm' });
            expect(written.ledger.filter((e) => e.effect === 'lost')).toEqual([]);
            const breps = await brepsIn(written.bytes);
            expect(breps.every((b) => b.valid && b.outward)).toBe(true);
            const again = await read3dm(written.bytes);
            if (!again.ok) throw new Error(again.error.message);
            expect(again.bodies.length).toBe(first.bodies.length);
            // A face read exactly is written on the same surface and read exactly again; facets written
            // as planes (or the bilinear patches four bent corners span) read as exact faces.
            expect(again.stats.exactNurbs + again.stats.planarFaces).toBeGreaterThanOrEqual(first.stats.exactNurbs + first.stats.planarFaces);
            const vols = (r: typeof first) => r.ok ? r.bodies.map((b) => volume(meshOf(b.model))) : [];
            const a = vols(first), b = vols(again);
            // Four corners of a facet the reader bent off its plane span a bilinear patch, not the facet's
            // own fan of triangles: the volume moves by far less than the bend.
            a.forEach((v, i) => expect(Math.abs(b[i] - v)).toBeLessThanOrEqual(1e-6 * Math.abs(v) + 1e-12));
        }, 120_000);
    }
});

describe('write3dm: trims', () => {
    // A face whose edges stray from its surface, by the edge tolerance the file
    // gave them, near a corner of the surface's domain, as the Rhino logo's bands
    // do after the first read (#1614): the points of the edge found on
    // the surface there crowd onto the corner, and a trim fitted through them
    // overshot the domain, which openNURBS' readers and the kernel's refuse.
    it('keeps every trim inside its surface\'s domain where an edge strays past a corner of it', async () => {
        const s = generalBump();
        const corners: [number, number][] = [[0.2, 0.2], [1, 0.2], [1, 1]];
        const vertices = corners.map(([u, v]) => generalBumpPoint(s, u, v));
        // The corner at the domain's corner, moved off it along the surface's diagonal, past the domain.
        vertices[2].add(generalBumpPoint(s, 1, 1).sub(generalBumpPoint(s, 0.99, 0.99)).normalize().multiplyScalar(0.05));
        // Each edge a Bézier through the surface's points along its trim, its ends on its vertices.
        const along = (a: readonly number[], b: readonly number[], n: number) =>
            Array.from({ length: n + 1 }, (_, k) => generalBumpPoint(s, a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n));
        const sides = [along(corners[0], corners[1], 3), along(corners[1], corners[2], 5), along(corners[2], corners[0], 7)];
        sides[1][sides[1].length - 1] = vertices[2].clone();
        sides[2][0] = vertices[2].clone();
        const tol = 0.6;
        const edges = sides.map((controls, k) => ({ from: k, to: (k + 1) % 3, curve: { type: 'bezier-general', controls } as EdgeCurve, tol }));
        const loop = edges.map((_, k) => ({ edge: k, reversed: false, paramTrim: lineTrim(corners[k], corners[(k + 1) % 3], tol) }));
        const mesh = new HalfEdgeMesh();
        const built = buildBrepShell(mesh, { vertices, edges, faces: [{ surface: { kind: 'trimmed-patch', patch: { kind: 'nurbs-surface', surface: s }, reversed: false }, loops: [loop] }] });
        if (isBrepShellRefusal(built)) throw new Error(built.detail);
        const written = await write3dm([{ model: modelOf(mesh) }]);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- rhino3dm's runtime objects
        const rh: any = await loadRhino3dm();
        const [brep] = [...rh.File3dm.fromByteArray(written.bytes).objects].map((o: { geometry: unknown }) => o.geometry) as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
        expect(brep.isValid).toBe(true);
        const du = brep.faces.get(0).underlyingSurface().domain(0), dv = brep.faces.get(0).underlyingSurface().domain(1);
        let outside = 0;
        for (let t = 0; t < brep.trims.count; t++) {
            const points = brep.trims.get(t).toNurbsCurve().points;
            for (let k = 0; k < points.count; k++) {
                // Homogeneous: (wx, wy, wz, w).
                const q = points.get(k), x = q.X / (q.W || 1), y = q.Y / (q.W || 1);
                outside = Math.max(outside, du.T0 - x, x - du.T1, dv.T0 - y, y - dv.T1);
            }
        }
        expect(outside).toBeLessThanOrEqual(0);
        const back = await read3dm(written.bytes);
        if (!back.ok) throw new Error(back.error.message);
        expect(back.stats.facets).toBe(0);
    }, 60_000);
});
