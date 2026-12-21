// Regression for docs/limitations/retired/adr-108-k7-the-general-imprint-does-not-cut-a-closed-band-all-the-way.md
import { describe, it, expect, beforeAll } from 'vitest';
import { loadCurveIntersectionSolver } from '../../math/CurveIntersection';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { sampleHalfEdgeUniform } from '../EdgeTessellation';

// ─── ADR-108 K7 — what the general imprint does not cut yet ──────────
//
// `Imprint.intersectAndImprint` (the Imprint Intersections kernel) cuts any two
// flat or rail-pair faces along every curve where they meet. Narrowed
// 2026-10-14: a curve all the way round a closed band divides it into two
// bands, a stretch ending on a hole's rim is a bridge (two divide the face),
// and two faces overlapping on one plane each take the other's outline.
// Narrowed 2026-10-15: a curve all the way round a band out of step with
// its rulings (a slanted plane through a cone, a curved sheet) divides it
// into two `trimmed-rail` pieces, and a stretch across a monogon wall's
// seam pillar has the pillar moved off it first. Narrowed 2026-10-18:
// a grid-kind face (a rational bicubic patch, a NURBS
// surface, a `trimmed-patch`) divides into `trimmed-patch` pieces along a
// `patch-intersection` edge. Narrowed 2026-11-28: a band carrying a decal
// is divided in its own `(u, v)` and the decal kept on its piece, and a
// tangent developable is cut as the other grid kinds are. Narrowed
// 2026-11-29: a cut through a decal, straight across it in the band's
// `(u, v)`, cuts the decal too (`BandFeatureCut.ts`), and so does one that
// bends across it, along the curve itself. Left alone (plan §8): a grid
// chart that will not agree with its curve (`surface-kind-unsupported`)
// and a curve round a band more than once (`wraps-band`).
describe('regression: ADR-108 K7 — the imprint does not cut a closed band all the way (found 2026-10-04, narrowed 2026-10-14, 2026-10-15, 2026-10-18, 2026-11-28 and 2026-11-29)', () => {
    beforeAll(async () => {
        const [{ loadDevelopedArcEvaluator }, { loadFaceIntersectionSolver }] = await Promise.all([
            import('../DevelopedArcCore'), import('../../math/FaceIntersection'),
        ]);
        await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
    });

    const plateAt = async (mesh: HalfEdgeMesh, z: number, holes: Vector3[][] = []): Promise<Face> => {
        const { handFace } = await import('../../math/CurveSurfaceIntersection.testutil');
        return handFace(mesh, [new Vector3(-3, -3, z), new Vector3(3, -3, z), new Vector3(3, 3, z), new Vector3(-3, 3, z)],
            () => ({ kind: 'planar' }), { holes });
    };

    it('CLOSED 2026-10-14: a plate through a cylinder divides the wall into two bands along the circle', async () => {
        const { buildMonogonSolid } = await import('../DevelopedArcTrim.testutil');
        const { intersectAndImprint } = await import('../Imprint');
        const { mesh, wall } = buildMonogonSolid({ radius: 1, height: 2 });
        const plate = await plateAt(mesh, 0.7);
        const r = intersectAndImprint(mesh, plate, wall);
        expect(r.cut.map((c) => c.faceId).sort()).toEqual([plate.id, wall.id].sort());
        expect(r.notCut).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('CLOSED 2026-10-14: a wall across a hole divides the plate (it was refused meets-hole)', async () => {
        const { handFace } = await import('../../math/CurveSurfaceIntersection.testutil');
        const { intersectAndImprint } = await import('../Imprint');
        const mesh = new HalfEdgeMesh();
        const plate = await plateAt(mesh, 0, [[new Vector3(-1, -1, 0), new Vector3(1, -1, 0), new Vector3(1, 1, 0), new Vector3(-1, 1, 0)]]);
        const wall = handFace(mesh, [new Vector3(0, -3, -1), new Vector3(0, 3, -1), new Vector3(0, 3, 1), new Vector3(0, -3, 1)],
            () => ({ kind: 'planar' }));
        const r = intersectAndImprint(mesh, plate, wall);
        expect(r.cut.find((c) => c.faceId === plate.id)!.pieces).toHaveLength(2);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('CLOSED 2026-10-14: two faces overlapping in one plane each take the other\'s outline (they were refused faces-overlap)', async () => {
        const { handFace } = await import('../../math/CurveSurfaceIntersection.testutil');
        const { intersectAndImprint } = await import('../Imprint');
        const mesh = new HalfEdgeMesh();
        const a = await plateAt(mesh, 0);
        const b = handFace(mesh, [new Vector3(1, 1, 0), new Vector3(5, 1, 0), new Vector3(5, 5, 0), new Vector3(1, 5, 0)],
            () => ({ kind: 'planar' }));
        const r = intersectAndImprint(mesh, a, b);
        expect(r.cut.map((c) => c.pieces.length)).toEqual([2, 2]);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('CLOSED 2026-10-15: a slanted plate through a cone divides the wall into two trimmed-rail pieces along the ellipse (it was refused wraps-band)', async () => {
        const { buildMonogonSolid } = await import('../DevelopedArcTrim.testutil');
        const { handFace } = await import('../../math/CurveSurfaceIntersection.testutil');
        const { intersectAndImprint } = await import('../Imprint');
        const { mesh, wall } = buildMonogonSolid({ radius: 1, height: 2, scale: 0.5 });
        const plate = handFace(mesh, [new Vector3(-3, -3, 0.7), new Vector3(3, -3, 1.3), new Vector3(3, 3, 1.3), new Vector3(-3, 3, 0.7)],
            () => ({ kind: 'planar' }));
        const r = intersectAndImprint(mesh, plate, wall);
        expect(r.notCut).toEqual([]);
        const pieces = r.cut.find((c) => c.faceId === wall.id)!.pieces;
        expect(pieces.map((p) => p.surface.kind)).toEqual(['trimmed-rail', 'trimmed-rail']);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('CLOSED 2026-10-15: a plate cutting a cylinder\'s rim across its seam pillar leaves one cut-off piece, the pillar moved off the cut', async () => {
        const { buildMonogonSolid } = await import('../DevelopedArcTrim.testutil');
        const { handFace } = await import('../../math/CurveSurfaceIntersection.testutil');
        const { intersectAndImprint } = await import('../Imprint');
        const { mesh, wall } = buildMonogonSolid({ radius: 1, height: 2 });
        // The pillar is the ruling through (1, 0); z = 2.2 − x cuts the top rim either side of it.
        const plate = handFace(mesh, [new Vector3(-1, -3, 3.2), new Vector3(3, -3, -0.8), new Vector3(3, 3, -0.8), new Vector3(-1, 3, 3.2)],
            () => ({ kind: 'planar' }));
        const r = intersectAndImprint(mesh, plate, wall);
        const onWall = r.cut.find((c) => c.faceId === wall.id)!;
        expect(onWall.pieces).toHaveLength(2);
        expect(onWall.edges).toHaveLength(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('CLOSED 2026-10-18: a plate through a bicubic patch divides it into two trimmed-patch pieces along a patch-intersection edge (it was refused surface-kind-unsupported)', async () => {
        const { bicubicPatch, handFace, FRAMES: frames } = await import('../../math/CurveSurfaceIntersection.testutil');
        const { intersectAndImprint } = await import('../Imprint');
        const fx = bicubicPatch(frames[0]);
        // A plate through a point of the patch, holding its normal there,
        // running past the patch both ways.
        const { p, n } = fx.target;
        const pn = new Vector3(0, 0, 1).cross(n).normalize();
        const e2 = pn.clone().cross(n).normalize();
        const corner = (x: number, y: number) => p.clone().addScaledVector(n, x).addScaledVector(e2, y);
        const plate = handFace(fx.mesh, [corner(-4, -5), corner(4, -5), corner(4, 5), corner(-4, 5)],
            () => ({ kind: 'planar' }));
        const r = intersectAndImprint(fx.mesh, plate, fx.face);
        expect(r.notCut).toEqual([]);
        const onPatch = r.cut.find((c) => c.faceId === fx.face.id)!;
        expect(onPatch.pieces.map((f) => f.surface.kind)).toEqual(['trimmed-patch', 'trimmed-patch']);
        expect(onPatch.edges.map((h) => h.curve.type)).toEqual(['patch-intersection']);
        expect(validateMesh(fx.mesh)).toEqual([]);
    });

    // Item (1), CLOSED 2026-11-28 (`BandFeatures.ts`): a band carrying a
    // decal is divided into two `trimmed-rail` pieces on its rail pair by
    // value, so the decal's `(u, v)` holds, and the decal is hosted on the
    // piece it lies in. A cut through the decal itself is still refused
    // `band-hosts-features` (`Imprint.bandFeatures.test.ts`).
    it('CLOSED 2026-11-28: a plate through a cylinder carrying a decal divides the wall (it was refused band-hosts-features)', async () => {
        const { buildMonogonSolid } = await import('../DevelopedArcTrim.testutil');
        const { imprintDevelopedCircle } = await import('../DevelopedCircleImprint');
        const { intersectAndImprint } = await import('../Imprint');
        const { mesh, wall } = buildMonogonSolid({ radius: 1, height: 2 });
        imprintDevelopedCircle(mesh, wall, [0.5, 0.8], 0.1);
        const plate = await plateAt(mesh, 0.7);
        const r = intersectAndImprint(mesh, plate, wall);
        expect(r.notCut).toEqual([]);
        expect(r.cut.map((c) => c.faceId).sort()).toEqual([plate.id, wall.id].sort());
        expect(validateMesh(mesh)).toEqual([]);
    });

    // Item (2), CLOSED 2026-11-28: a tangent developable is cut as the
    // other grid kinds are, into `trimmed-patch` pieces; rule 27 reads its
    // pieces' edges, its own `s`-side boundary included
    // (`Imprint.gridPatch.test.ts`, three frames, three plates each).
    it('CLOSED 2026-11-28: a plate through a tangent developable divides it (it was refused face-kind-unsupported)', async () => {
        const { tangentDevelopable, FRAMES } = await import('../../math/CurveSurfaceIntersection.testutil');
        const { intersectAndImprint } = await import('../Imprint');
        const fx = tangentDevelopable(FRAMES[0]);
        const plate = await plateAt(fx.mesh, 0.75);
        const r = intersectAndImprint(fx.mesh, plate, fx.face);
        expect(r.notCut).toEqual([]);
        expect(r.cut.map((c) => c.faceId)).toContain(fx.face.id);
        expect(validateMesh(fx.mesh)).toEqual([]);
    });

    it('CLOSED 2026-11-29: a plate through a decal on a cylinder cuts the wall and the decal (it was refused band-hosts-features; BandFeatureCut.ts)', async () => {
        const { buildMonogonSolid } = await import('../DevelopedArcTrim.testutil');
        const { imprintDevelopedCircle } = await import('../DevelopedCircleImprint');
        const { intersectAndImprint } = await import('../Imprint');
        const { mesh, wall } = buildMonogonSolid({ radius: 1, height: 2 });
        imprintDevelopedCircle(mesh, wall, [0.5, 0.8], 0.1);
        const plate = await plateAt(mesh, 1.6);
        const r = intersectAndImprint(mesh, plate, wall);
        expect(r.notCut).toEqual([]);
        expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'host-patch')).toHaveLength(2);
        expect(validateMesh(mesh)).toEqual([]);
    });

    // Item (1), the rest: a cut that bends across the decal in the band's
    // `(u, v)` (a slanted plate) cuts it along the ellipse itself, lying on
    // the wall (rule 18 reads it by its samples).
    it('CLOSED 2026-11-29: a slanted plate through a decal on a cylinder cuts the wall and the decal along the ellipse (it was refused band-hosts-features)', async () => {
        const { buildMonogonSolid } = await import('../DevelopedArcTrim.testutil');
        const { imprintDevelopedCircle } = await import('../DevelopedCircleImprint');
        const { intersectAndImprint } = await import('../Imprint');
        const { handFace } = await import('../../math/CurveSurfaceIntersection.testutil');
        const { mesh, wall } = buildMonogonSolid({ radius: 1, height: 2 });
        imprintDevelopedCircle(mesh, wall, [1 / 6, 0.725], 0.1);
        // Through the decal's middle, rising 0.9 in z for 1 in x: an ellipse from
        // z = 0.1 to 1.9, curving across the decal in the wall's (u, v).
        const disc = [...mesh.faces.values()].find((f) => f.surface.kind === 'host-patch')!;
        const ps = mesh.getFaceHalfEdges(disc).map((h) => h.vertex.position);
        const c = ps.reduce((a, p) => a.add(p), new Vector3()).divideScalar(ps.length);
        const z = (x: number) => c.z + 0.9 * (x - c.x);
        const plate = handFace(mesh, [new Vector3(-1.05, -3, z(-1.05)), new Vector3(1.05, -3, z(1.05)), new Vector3(1.05, 3, z(1.05)), new Vector3(-1.05, 3, z(-1.05))],
            () => ({ kind: 'planar' }));
        const { computeFaceSurfaceArea } = await import('../FaceArea');
        const discArea = computeFaceSurfaceArea(mesh, disc);
        const r = intersectAndImprint(mesh, plate, wall);
        expect(r.notCut).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
        const halves = [...mesh.faces.values()].filter((f) => f.surface.kind === 'host-patch');
        expect(halves).toHaveLength(2);
        const areas = halves.map((f) => computeFaceSurfaceArea(mesh, f));
        for (const d of halves) {
            // Each half lies on the side of the plate its host piece is on.
            const host = mesh.faces.get(d.surface.kind === 'host-patch' ? d.surface.hostFaceId : '')!;
            expect(host.surface.kind).toBe('trimmed-rail');
            const above = (p: Vector3) => p.z - z(p.x);
            const hostSide = Math.sign(mesh.getFaceHalfEdges(host).flatMap((h) => sampleHalfEdgeUniform(h, 9, mesh)).map(above).reduce((a, b) => a + b, 0));
            for (const p of mesh.getFaceHalfEdges(d).flatMap((h) => sampleHalfEdgeUniform(h, 9, mesh))) {
                expect(above(p) * hostSide).toBeGreaterThan(-1e-9);
            }
        }
        expect(Math.abs(areas[0] + areas[1] - discArea)).toBeLessThan(1e-6 * discArea);
        // Each half tessellates on its host (the composer's conversion, which the screen draws).
        const { halfEdgeToMeshGL } = await import('../MeshGLConverter');
        for (const d of halves) expect(halfEdgeToMeshGL(mesh, 0, new Set([d.id])).triVerts.length).toBeGreaterThan(0);
    });

    // Items (2) and (3): a spiral ramp through a cylinder meets its wall
    // along a helix round it more than once. The chart of that curve read
    // the wall's `u` on past a whole turn and the edge's solve called it off
    // the wall's domain, so the chart would not agree (`surface-kind-unsupported`);
    // a closed band's `u` now runs on by whole turns. Rim to rim the helix
    // crosses every ruling, so the seam pillar stays and divides the region
    // it crosses: the pieces' areas sum to the wall's.
    for (const [name, turns, pitch, z0] of [
        ['a spiral ramp round a cylinder twice, ending inside the wall', 2, 0.8, 0.1],
        ['a spiral ramp round a cylinder twice, rim to rim', 2, 1.2, -0.2],
        ['a spiral ramp round a cylinder three times, rim to rim', 3, 0.9, -0.3],
    ] as const) {
        it(`CLOSED 2026-11-29: ${name} cuts the wall and the ramp along the helix (it was refused surface-kind-unsupported)`, async () => {
            const { buildMonogonSolid } = await import('../DevelopedArcTrim.testutil');
            const { addHelicalStrip } = await import('../HelicalStrip.testutil');
            const { intersectAndImprint } = await import('../Imprint');
            const { computeFaceSurfaceArea } = await import('../FaceArea');
            const { mesh, wall } = buildMonogonSolid({ radius: 1, height: 2 });
            const ramp = addHelicalStrip(mesh, { turns, pitch, z0, r0: 0.9, r1: 1.1, phase: 0.4 });
            const r = intersectAndImprint(mesh, ramp, wall);
            expect(r.notCut).toEqual([]);
            expect(validateMesh(mesh)).toEqual([]);
            const walls = [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail' || f.surface.kind === 'ruled');
            expect(walls.every((f) => f.surface.kind === 'trimmed-rail')).toBe(true);
            const area = walls.reduce((a, f) => a + computeFaceSurfaceArea(mesh, f), 0);
            expect(Math.abs(area - 4 * Math.PI)).toBeLessThan(1e-9 * 4 * Math.PI);
            expect([...mesh.halfEdges.values()].some((h) => h.curve.type === 'patch-intersection')).toBe(true);
        }, 60_000);
    }
});
