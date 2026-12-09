// Regression for docs/limitations/retired/adr-106-phase-4-imprint-intersections-cuts-a-ruled-face-along-the-curve-it-s.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { closeBottomFromNullFaceLoop } from '../CuboidBuilder';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../../math/FaceIntersection';
import { imprintIntersections, railPairOfFace, type ImprintIntersectionsResult } from '../SurfaceIntersectionImprint';

// ---------------------------------------------------------------------------
// ADR-106 Phase 4 — Imprint Intersections refused a crossing second cut, a face
// with a hole, and a curve that stops inside the face. RETIRED 2026-10-18:
// the verb has run ADR-108 K7's general imprint since 2026-10-03, which
// does all three, and Phase 4's single-face cut (`imprintSurfaceIntersection`,
// where the refusals lived) was removed. These pin the closures on the
// live path, `imprintIntersections`; they previously asserted the refusals.
// ---------------------------------------------------------------------------
describe('regression: ADR-106 Phase 4 — a sheet is cut along a shared curve; a crossing second cut, a holed face and a curve that stops inside are refused — RETIRED 2026-10-18', () => {
    beforeAll(async () => {
        await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
    });
    // Rotated and off-origin: an axis-aligned sheet hides conditioning errors.
    const tilt = (p: Vector3): Vector3 => p.applyAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7).add(new Vector3(40, -25, 12));
    const at = (x: number, y: number, z: number): Vector3 => tilt(new Vector3(x, y, z));
    const sheet = (mesh: HalfEdgeMesh, pts: Vector3[]): Face => {
        const vs = pts.map((p) => mesh.addVertex(p));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
        return [...mesh.faces.values()].at(-1)!;
    };
    const build = () => {
        const mesh = new HalfEdgeMesh();
        const face = sheet(mesh, [at(-2, -2, 0), at(2, -2, 1.2), at(2, 2, -0.6), at(-2, 2, 1)]);
        const across = sheet(mesh, [at(-3, 0.3, -3), at(3, -0.4, -3), at(3, 1.0, 3), at(-3, -0.8, 3)]);
        return { mesh, face, across };
    };
    const piecesOf = (r: ImprintIntersectionsResult, f: Face): Face[] => r.cut.find((c) => c.faceId === f.id)?.pieces ?? [];

    it('positive control: a sheet crossed by another is two valid pieces', () => {
        const { mesh, face, across } = build();
        expect(piecesOf(imprintIntersections(mesh, face, across), face)).toHaveLength(2);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('CLOSED: a second cut that crosses the first divides both pieces', () => {
        const { mesh, face, across } = build();
        const pieces = piecesOf(imprintIntersections(mesh, face, across), face);
        const crossing = sheet(mesh, [at(-1.2, -3, -3), at(-1.5, 3, -3), at(-1.6, 3, 3), at(-0.9, -3, 3)]);
        for (const piece of pieces) expect(piecesOf(imprintIntersections(mesh, piece, crossing), piece)).toHaveLength(2);
        expect(validateMesh(mesh)).toEqual([]);
    }, 60_000);

    it('CLOSED: a curve that stops inside the face lies in it as a wire', () => {
        const mesh = new HalfEdgeMesh();
        const face = sheet(mesh, [at(-2, -2, 0), at(2, -2, 1.2), at(2, 2, -0.6), at(-2, 2, 1)]);
        const short = sheet(mesh, [at(-0.5, 0.2, -3), at(0.5, -0.1, -3), at(0.5, 0.4, 3), at(-0.5, -0.3, 3)]);
        const r = imprintIntersections(mesh, face, short);
        const onFace = r.cut.find((c) => c.faceId === face.id)!;
        expect(onFace.pieces).toEqual([face]);
        expect(onFace.wires).toHaveLength(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('CLOSED: a face with a hole is cut', () => {
        const { mesh, face, across } = build();
        // A pipe through the sheet, clear of the cut, leaves it with a hole.
        const up = at(0, 0, 1).sub(at(0, 0, 0)).normalize();
        const { face: disk } = mesh.makeCircleEdge(at(-1.2, -1.3, -3), 0.4, up);
        const bottom = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, 6);
        closeBottomFromNullFaceLoop(mesh, bottom);
        const wall = [...mesh.faces.values()].find((f) => f !== face && f !== across
            && f.surface.kind === 'ruled' && railPairOfFace(f)?.rails.railA.type === 'arc')!;
        expect(wall).toBeDefined();
        imprintIntersections(mesh, face, wall);
        expect(face.innerLoops).toHaveLength(1);
        expect(validateMesh(mesh)).toEqual([]);
        const pieces = piecesOf(imprintIntersections(mesh, face, across), face);
        expect(pieces).toHaveLength(2);
        expect(pieces.reduce((n, f) => n + f.innerLoops.length, 0)).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
    }, 60_000);
});
