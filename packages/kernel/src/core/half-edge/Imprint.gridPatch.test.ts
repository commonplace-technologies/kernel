/**
 * ADR-108 K7 — the general imprint cuts a grid-kind
 * face (a rational bicubic patch, a NURBS surface, a `trimmed-patch`)
 * along a curve lying on it: each piece is a `trimmed-patch` face carrying
 * the surface by value, and the curve is a `patch-intersection` edge (both
 * surfaces by value). A tangent developable is still refused, typed, with
 * the face left as it was.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { IntersectAndImprintRejection, intersectAndImprint } from './Imprint';
import { bicubicPatch, handFace, nurbs, tangentDevelopable, FRAMES, type Fixture, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { gridPatchImplOrNull } from './TrimmedPatchCore';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import { meshFromJSON, meshToJSON } from './HalfEdgeMeshIO';
import { revolveOpenProfile } from './Revolve';
import { exactRevolutionWalls, revolveStations } from './RevolveExact';
import { splitProfileSegments } from './RevolvePatch';
import { normalizeArcBasis, type ArcCurve } from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { addCuboidShell } from './CuboidBuilder';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { projectToGrid, type GridSurfaceValue } from '../math/GridSurface';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

const area = (mesh: HalfEdgeMesh, f: Face): number => gridPatchImplOrNull()!.area(mesh, f)!;
const areaOf = (mesh: HalfEdgeMesh, faces: readonly Face[]): number => faces.reduce((acc, f) => acc + area(mesh, f), 0);

/** Saved and read back: valid, with the same faces. */
const roundTrips = (mesh: HalfEdgeMesh, opts: { expectClosed?: boolean } = {}): void => {
    const back = new HalfEdgeMesh();
    meshFromJSON(back, meshToJSON(mesh));
    expect(validateMesh(back, undefined, opts)).toEqual([]);
    const kinds = (m: HalfEdgeMesh) => [...m.faces.values()].map((f) => f.surface.kind).sort();
    expect(kinds(back)).toEqual(kinds(mesh));
};

/** The curve of a `patch-intersection` edge lies on the grid surface `g`, all along. */
const expectOnGrid = (h: HalfEdge, g: GridSurfaceValue, scale: number): void => {
    expect(h.curve.type).toBe('patch-intersection');
    if (h.curve.type !== 'patch-intersection') return;
    const ts = Array.from({ length: 33 }, (_, i) => i / 32);
    for (const p of patchIntersectionImplOrNull()!.pointsAt(h.curve, ts)) {
        expect(projectToGrid(g, p).dist).toBeLessThan(1e-9 * scale);
    }
};

/** A plate holding the surface normal at the fixture's target point, running past the patch. */
const plateThrough = (fx: Fixture, f: Frame): Face => {
    const { p, n } = fx.target;
    const e2 = new Vector3(0, 0, 1).cross(n).normalize().cross(n).normalize();
    const corner = (x: number, y: number) => p.clone().addScaledVector(n, x * f.k).addScaledVector(e2, y * f.k);
    return handFace(fx.mesh, [corner(-4, -5), corner(4, -5), corner(4, 5), corner(-4, 5)], () => ({ kind: 'planar' }));
};

/** The fixture's rational bicubic dome, turned `tilt` about x and lifted `dz`, in `mesh`. */
const dome = (mesh: HalfEdgeMesh, tilt = 0, dz = 0): Face => {
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            const x = (i - 1.5) * 1.6, y = (j - 1.5) * 1.6;
            const z = 1.2 - 0.22 * (x * x + y * y) + 0.15 * x;
            controls.push(new Vector3(x, y * Math.cos(tilt) - z * Math.sin(tilt), y * Math.sin(tilt) + z * Math.cos(tilt) + dz));
            weights.push(1 + 0.3 * Math.sin(1.7 * i + 0.9 * j));
        }
    }
    return mesh.makeRationalBezierBicubicPatchFace(controls, weights)!;
};

describe('E7 — a curve across a grid-kind face divides it into two trimmed-patch pieces', () => {
    for (const [name, make] of [['rational bicubic patch', bicubicPatch], ['NURBS surface', nurbs]] as const) {
        for (const f of FRAMES) {
            it(`a plate through a ${name}, ${f.name}: two trimmed-patch pieces along a patch-intersection edge, areas summing to the patch's`, () => {
                const fx = make(f);
                const g = fx.face.surface as GridSurfaceValue;
                const before = area(fx.mesh, fx.face);
                const plate = plateThrough(fx, f);
                const r = intersectAndImprint(fx.mesh, plate, fx.face);
                expect(r.notCut).toEqual([]);
                const onPatch = r.cut.find((c) => c.faceId === fx.face.id)!;
                const onPlate = r.cut.find((c) => c.faceId === plate.id)!;
                expect(onPatch.pieces.map((p) => p.surface.kind)).toEqual(['trimmed-patch', 'trimmed-patch']);
                for (const p of onPatch.pieces) {
                    if (p.surface.kind === 'trimmed-patch') expect(p.surface.patch).not.toBe(g); // by value
                }
                expect(onPatch.edges).toHaveLength(1);
                expectOnGrid(onPatch.edges[0], g, fx.scale);
                // The curve runs out of the patch inside the plate: there it is a wire.
                expect(onPlate.wires).toHaveLength(1);
                expect(onPlate.wires[0].curve.type).toBe('patch-intersection');
                expect(validateMesh(fx.mesh)).toEqual([]);
                expect(Math.abs(areaOf(fx.mesh, onPatch.pieces) - before)).toBeLessThan(1e-9 * before);
                roundTrips(fx.mesh);
            });
        }
    }

    it('two crossing bicubic patches each divide into two trimmed-patch pieces along one curve on both', () => {
        const mesh = new HalfEdgeMesh();
        const a = dome(mesh), b = dome(mesh, Math.PI / 2, 0.3);
        const ga = a.surface as GridSurfaceValue, gb = b.surface as GridSurfaceValue;
        const before = new Map([[a.id, area(mesh, a)], [b.id, area(mesh, b)]]);
        const r = intersectAndImprint(mesh, a, b);
        expect(r.notCut).toEqual([]);
        expect(r.cut).toHaveLength(2);
        for (const c of r.cut) {
            expect(c.pieces.map((p) => p.surface.kind)).toEqual(['trimmed-patch', 'trimmed-patch']);
            expect(c.edges).toHaveLength(1);
            expectOnGrid(c.edges[0], ga, 6);
            expectOnGrid(c.edges[0], gb, 6);
            const was = before.get(c.faceId)!;
            expect(Math.abs(areaOf(mesh, c.pieces) - was)).toBeLessThan(1e-9 * was);
        }
        expect(validateMesh(mesh)).toEqual([]);
        roundTrips(mesh);
    });

    it('a cylinder through a bicubic dome: the dome takes an island, the wall divides into two trimmed-rail pieces', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 1, height: 2 });
        const d = dome(mesh);
        const g = d.surface as GridSurfaceValue;
        const before = area(mesh, d);
        const r = intersectAndImprint(mesh, wall, d);
        expect(r.notCut).toEqual([]);
        const onWall = r.cut.find((c) => c.faceId === wall.id)!;
        const onDome = r.cut.find((c) => c.faceId === d.id)!;
        expect(onWall.pieces.map((p) => p.surface.kind)).toEqual(['trimmed-rail', 'trimmed-rail']);
        expect(onDome.pieces.map((p) => p.surface.kind)).toEqual(['trimmed-patch', 'trimmed-patch']);
        expect(mesh.faces.get(d.id)!.innerLoops).toHaveLength(1);
        for (const h of [...onWall.edges, ...onDome.edges]) {
            expectOnGrid(h, g, 6);
            if (h.curve.type !== 'patch-intersection') continue;
            // …and on the cylinder.
            for (const p of patchIntersectionImplOrNull()!.pointsAt(h.curve, [0, 0.3, 0.7, 1])) {
                expect(Math.abs(Math.hypot(p.x, p.y) - 1)).toBeLessThan(1e-9);
            }
        }
        expect(validateMesh(mesh)).toEqual([]);
        expect(Math.abs(areaOf(mesh, onDome.pieces) - before)).toBeLessThan(1e-9 * before);
        roundTrips(mesh);
    });
});

// ─── A closed solid: a revolved sphere ───────────────────────────────

const R = 2;

/** A sphere of radius `R` about the origin: eight revolved patches (ADR-028 R4 slice 3), closed. */
function sphere(mesh: HalfEdgeMesh): Face[] {
    const top = new Vector3(0, 0, R), bottom = new Vector3(0, 0, -R);
    const arc: ArcCurve = normalizeArcBasis({
        type: 'arc', center: new Vector3(), normal: new Vector3(0, -1, 0), radius: R,
        startAngle: Math.PI / 2, sweepAngle: -Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    const sp = splitProfileSegments([top, bottom], [arc], false, Math.PI / 2);
    const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
    const axis = { origin: new Vector3(), direction: new Vector3(0, 0, 1) };
    const stations = revolveStations(2 * Math.PI);
    const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, 2 * Math.PI);
    exactRevolutionWalls(mesh, sideFaces, axis, (2 * Math.PI) / stations,
        sp.curves.map((curve, k) => ({ a: sp.points[k], b: sp.points[k + 1], curve })));
    return [...mesh.faces.values()].filter((f) => f.surface.kind === 'rational-bezier-bicubic-patch');
}

describe('E7 — the top of a box through a revolved sphere', () => {
    it('cuts each upper patch at z = 1; the box top takes a disc; both solids stay closed; areas and the round trip hold', () => {
        const mesh = new HalfEdgeMesh();
        const patches = sphere(mesh);
        expect(patches).toHaveLength(8);
        const box = addCuboidShell(mesh, { min: new Vector3(-3, -3, -3), max: new Vector3(3, 3, 1) });
        const top = box.find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - 1) < 1e-12))!;
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const before = areaOf(mesh, patches);
        let cut = 0, refused = 0;
        for (const p of patches) {
            let r;
            try {
                r = intersectAndImprint(mesh, top, mesh.faces.get(p.id)!);
            } catch (e) {
                // The lower four do not reach z = 1.
                expect(e).toBeInstanceOf(IntersectAndImprintRejection);
                expect((e as IntersectAndImprintRejection).reason).toBe('no-intersection');
                refused++;
                continue;
            }
            cut++;
            expect(r.notCut).toEqual([]);
            const onPatch = r.cut.find((c) => c.faceId === p.id)!;
            expect(onPatch.pieces.map((q) => q.surface.kind)).toEqual(['trimmed-patch', 'trimmed-patch']);
            for (const h of onPatch.edges) {
                // The plane's section of a sphere is a circle, in closed form (`SphereTorusForm.ts`).
                expect(h.curve.type).toBe('arc');
                if (h.curve.type !== 'arc') continue;
                for (const q of [0, 0.25, 0.5, 0.75, 1].map((t) => pointOnArc(h.curve as ArcCurve, t))) {
                    expect(Math.abs(q.length() - R)).toBeLessThan(1e-12 * R);
                    expect(Math.abs(q.z - 1)).toBeLessThan(1e-12);
                }
            }
            // Wires lie in the box top until their ring closes.
            expect(validateMesh(mesh)).toEqual([]);
        }
        expect([cut, refused]).toEqual([4, 4]);
        // The four quarter circles closed into a disc in the box top.
        expect(mesh.faces.get(top.id)!.innerLoops).toHaveLength(1);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const onSphere = [...mesh.faces.values()]
            .filter((f) => f.surface.kind === 'trimmed-patch' || f.surface.kind === 'rational-bezier-bicubic-patch');
        // The four cut patches are eight pieces; the lower four are as they were.
        expect(onSphere.map((f) => f.surface.kind).sort()).toEqual([
            ...Array(4).fill('rational-bezier-bicubic-patch'), ...Array(8).fill('trimmed-patch'),
        ]);
        const after = areaOf(mesh, onSphere);
        expect(Math.abs(after - before)).toBeLessThan(1e-9 * before);
        expect(Math.abs(after - 4 * Math.PI * R * R)).toBeLessThan(1e-9 * after);
        roundTrips(mesh, { expectClosed: true });
        // Four imprints, the validations, the round trip and twenty areas
        // on the sphere: 2–3 s alone, past the default under load.
    }, 30_000);
});

// ─── Still refused ───────────────────────────────────────────────────

describe('E7 — a curve across a tangent developable divides it into two trimmed-patch pieces (it was refused face-kind-unsupported; 2026-11-28)', () => {
    /** The plate through the surface point at `(t, s)` holding its normal there. */
    const plateAt = (fx: Fixture, f: Frame, t: number, sv: number): Face => {
        const at = fx.at!;
        const h = 1e-5;
        const p = at(t, sv);
        const n = at(t + h, sv).sub(at(t - h, sv)).cross(at(t, sv + h).sub(at(t, sv - h))).normalize();
        return plateThrough({ ...fx, target: { p, n } }, f);
    };
    for (const f of FRAMES) {
        for (const [t, sv] of [[0.45, 0.7], [0.15, 0.3], [0.8, 0.9]] as const) {
            it(`${f.name}, through (t, s) = (${t}, ${sv}): two pieces along a patch-intersection edge, areas summing to the face's`, () => {
                const fx = tangentDevelopable(f);
                const g = fx.face.surface as GridSurfaceValue;
                const before = area(fx.mesh, fx.face);
                const plate = plateAt(fx, f, t, sv);
                const r = intersectAndImprint(fx.mesh, plate, fx.face);
                expect(r.notCut).toEqual([]);
                const onFace = r.cut.find((c) => c.faceId === fx.face.id)!;
                // Each curve the plate leaves on the face divides one piece in two.
                expect(onFace.edges.length).toBeGreaterThan(0);
                expect(onFace.pieces).toHaveLength(onFace.edges.length + 1);
                expect(onFace.pieces.every((p) => p.surface.kind === 'trimmed-patch')).toBe(true);
                for (const e of onFace.edges) expectOnGrid(e, g, fx.scale);
                expect(validateMesh(fx.mesh)).toEqual([]);
                expect(Math.abs(areaOf(fx.mesh, onFace.pieces) - before)).toBeLessThan(1e-9 * before);
                roundTrips(fx.mesh);
            });
        }
    }
});
