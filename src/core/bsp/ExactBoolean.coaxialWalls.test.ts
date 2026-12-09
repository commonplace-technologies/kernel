/**
 * A cutter whose cylinder wall lies on a coaxial wall of the part, of the
 * same radius: two Offset (push) carves of DeepCAD flat faces, which the
 * exact Boolean refused `imprint:unpartnered` (and the carve then refused
 * `offset.carve-not-exact`).
 *
 * - DeepCAD 0058: a blind hole's floor pushed up to the floor of the hole
 *   above it. The cutter's wall runs up inside the upper hole's wall and
 *   stops 1.8e-5 short of its mouth.
 * - DeepCAD 0008: a disc's top pushed down beside a pin. The cutter's wall
 *   lies on the disc's rim wall.
 *
 * K3 reads each pair of walls as one surface over an area (`overlap`),
 * and each wall is given the other's loop. Three things in the way, each
 * pinned below: the other wall's rulings and rims ran past this wall's
 * rims and were skipped whole as off the face (now clipped to the face,
 * `CoaxialOverlap`); dividing a hole's wall round by the cutter's rim
 * twisted one of the two pieces (`BandSplitSense`); and the section of the
 * cutter's wall by the hole's floor came back in fragments just past the
 * floor rim's start (`BoundaryAlong`).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { imprint } from '../half-edge/Imprint';
import { railPairOfFace } from '../half-edge/RailPairOfFace';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { faceFaceCurves, loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { railPoint } from '../math/RailPairEval';
import { withOperandWeld } from './BooleanScale';
import { exactBoolean } from './ExactBoolean';
import fixture from './ExactBoolean.coaxialWalls.fixture.json';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

function load(json: unknown): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    meshFromJSON(m, json as never);
    return m;
}

const volumeOf = (m: HalfEdgeMesh) => computeMassProperties(m).volume ?? NaN;

/** The hole: radius 3e-3 about the vertical line through (0.015, 0.015). */
const AXIS = { x: 0.015, y: 0.015 }, R = 0.003;
const offAxis = (p: Vector3) => Math.abs(Math.hypot(p.x - AXIS.x, p.y - AXIS.y) - R);

function subtract(pair: { a: unknown; b: unknown }) {
    const a = load(pair.a), b = load(pair.b);
    const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
    return { a, b, r };
}

describe('a cutter wall on a coaxial wall of one radius', () => {
    it('DeepCAD 0058: the floor between two holes is cut out exactly', () => {
        const { a, r } = subtract(fixture.deepcad0058);
        expect(r.kind === 'refused' ? `${r.stage}:${r.reason} ${r.message}` : 'exact').toBe('exact');
        if (r.kind !== 'exact') return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        // The solid between the lower hole's floor (z = 0.012) and the upper's (0.048) is gone.
        const removed = Math.PI * R * R * (0.048 - 0.012);
        expect(volumeOf(r.mesh) / (volumeOf(a) - removed)).toBeCloseTo(1, 9);
        // Every curved face is exact: nothing faceted.
        expect([...r.mesh.faces.values()].filter((f) => f.surface.kind === 'planar' && r.mesh.getFaceHalfEdges(f).length === 3)).toEqual([]);
    });

    it('DeepCAD 0008: the disc is cut down beside the pin exactly', () => {
        const { a, b, r } = subtract(fixture.deepcad0008);
        expect(r.kind === 'refused' ? `${r.stage}:${r.reason} ${r.message}` : 'exact').toBe('exact');
        if (r.kind !== 'exact') return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        // The cutter lies inside the part (its wall on the part's rim).
        expect(volumeOf(r.mesh) / (volumeOf(a) - volumeOf(b))).toBeCloseTo(1, 9);
    });

    it('divides a hole\'s wall round by a circle into two pieces that both lie on the wall', () => {
        const a = load(fixture.deepcad0058.a);
        const wall = [...a.faces.values()].find((f) => f.surface.kind === 'ruled' && f.surface.railA.curve.type === 'arc'
            && a.getFaceVertices(f).every((v) => v.position.z >= 0.048 - 1e-9))!;
        const z = 0.054;
        const ring = { type: 'arc' as const, center: new Vector3(AXIS.x, AXIS.y, z), normal: new Vector3(0, 0, 1), radius: R, startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: new Vector3(1, 0, 0) };
        const p = new Vector3(AXIS.x + R, AXIS.y, z);
        const res = withOperandWeld([a], () => imprint(a, [{ curve: ring, start: p, end: p.clone() }], [wall])).faces[0];
        expect(res.pieces).toHaveLength(2);
        for (const piece of res.pieces) {
            const pair = railPairOfFace(piece)!.rails;
            // Each ruling's midpoint on the cylinder (a twisted piece's ran 2e-3 inside it).
            for (let i = 1; i < 8; i++) {
                const mid = railPoint(pair.railA, i / 8).lerp(railPoint(pair.railB, i / 8), 0.5);
                expect(offAxis(mid)).toBeLessThan(1e-12);
            }
        }
        expect(validateMesh(a, undefined, { expectClosed: true })).toEqual([]);
    });

    it('reads a plane\'s section of the cutter wall along the floor\'s rim as one curve, past the rim\'s start', () => {
        const a = load(fixture.deepcad0058.a), b = load(fixture.deepcad0058.b);
        const floor = [...a.faces.values()].find((f) => f.surface.kind === 'planar'
            && a.getFaceVertices(f).every((v) => Math.abs(v.position.z - 0.048) < 1e-9))!;
        const merged = new Map([...a.faces, ...b.faces]);
        for (const w of [...b.faces.values()].filter((f) => f.surface.kind === 'ruled')) {
            const r = faceFaceCurves(floor, w, { faces: merged });
            expect(r.kind).toBe('intersection');
            if (r.kind !== 'intersection') continue;
            // One stretch per wall (it came back as three, with gaps just past the rim's start).
            expect(r.curves).toHaveLength(1);
        }
    });
});
