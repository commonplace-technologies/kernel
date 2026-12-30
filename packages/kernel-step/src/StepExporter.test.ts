/**
 * ADR-114 Phases 1 to 3 — the STEP writer, read back with the kernel's own
 * STEP reader (`StepFile.ts`) for structure. Geometry against a real CAD
 * kernel is a separate oracle, not in this repository: set `STEP_ORACLE_OUT` to a directory
 * and this suite writes its corpus there (each `.step` with a `.json` of
 * what it must measure: solids, open shells, volume, area, and points of
 * the kernel's own surfaces that must lie on the written faces, and the
 * colors its faces must carry).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../../kernel/src/core/math/linear';
import { mkdirSync, writeFileSync } from 'node:fs';
import { HalfEdgeMesh, type Face, type HalfEdge } from '@commonplace-technologies/kernel/step-support';
import { addCuboidShell, addCurvedPolygonPrismShell, closeBottomFromNullFaceLoop } from '../../kernel/src/core/half-edge/CuboidBuilder';
import { loadDevelopedArcEvaluator } from '../../kernel/src/core/half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../../kernel/src/core/half-edge/HostPatchCore';
import { loadRadialRing } from '../../kernel/src/core/half-edge/RadialRingCore';
import { computeFaceFlux, computeFaceSurfaceArea } from '../../kernel/src/core/half-edge/FaceArea';
import { sampleHalfEdgeAtParameters } from '../../kernel/src/core/half-edge/EdgeTessellation';
import { resolveRailBFlip } from '../../kernel/src/core/half-edge/RuledSurface';
import { HOSTS, bump, imprint } from '../../kernel/src/core/half-edge/DevelopedDiscBump.testutil';
import { FRAMES, bezierSheet, chartNormal, chartPoint, tiltedBand, type GWall } from '../../kernel/src/core/half-edge/GeodesicCircle.testutil';
import { imprintDevelopedCircle } from '../../kernel/src/core/half-edge/DevelopedCircleImprint';
import { RADIAL_FIXTURES, RADIAL_FRAMES } from '../../kernel/src/core/half-edge/RadialFixtures.testutil';
import { handFace } from '../../kernel/src/core/math/CurveSurfaceIntersection.testutil';
import { gridPoint } from '../../kernel/src/core/math/GridSurface';
import { railPairNormal, railPairPoint } from '../../kernel/src/core/math/RailPairEval';
import { offsetWall } from '../../kernel/src/core/half-edge/OffsetWall';
import type { BezierCurve, EdgeCurve, RationalBezierCubic } from '../../kernel/src/core/half-edge/EdgeCurve';
import { pointOnArc } from '../../kernel/src/core/math/ArcMath';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';
import { StepTree, place, placed } from './StepExporter.testutil';
import { readStepFile } from '@commonplace-technologies/kernel/step-support';
import { readStep } from './stepApi';
import { revolve, revolveSweepOfDegrees } from '../../kernel/src/core/half-edge/RevolveCompose';
import { stepReal, stepString } from '@commonplace-technologies/kernel/step-support';
import { compatibleRails, conicNurbs, curveNurbs, evalNurbs, fitCurve } from '../../kernel/src/core/io/brep/StepNurbs';
import { describeStepSummary, exportPlacements, exportStep, stepPlacements, type StepExportResult } from './StepExporter';
import { setEdgeTolerance, setVertexTolerance } from '../../kernel/src/core/half-edge/ToleranceOps';

const T0 = new Date('2026-10-18T00:00:00Z');
const OUT = process.env.STEP_ORACLE_OUT;
const opts = { projectName: 'Test', author: '', timestamp: T0 };

/** What the oracle must find in a file: `points` must lie on its faces. */
interface OracleExpect {
    volume?: number; area?: number; solids: number; sheets?: number; points?: Vector3[];
    /** sRGB colors, 0 to 1, that some face must carry. */
    colors?: number[][];
    /** Assembly components (placed occurrences) in the tree. */
    components?: number;
    /** Faces of each kind of surface as OCCT reads them (`cylinder`, `cone`, `plane`, `bspline`). */
    surfaces?: Record<string, number>;
}

/** Write the file and what the oracle must find, when asked to. */
function corpus(name: string, r: StepExportResult, expect: OracleExpect): void {
    if (!OUT) return;
    mkdirSync(OUT, { recursive: true });
    writeFileSync(`${OUT}/${name}.step`, r.text);
    const points = expect.points?.map((p) => [p.x, p.y, p.z]);
    writeFileSync(`${OUT}/${name}.json`, JSON.stringify({ ...expect, points, tolerance: r.summary.tolerance }));
}

/** The kernel's own `S(u, v)` of a rail-pair face, as `normalAt` pairs the rails. */
function ruledPoint(face: Face, u: number, v: number): Vector3 {
    const { railA, railB } = face.surface as { railA: HalfEdge; railB: HalfEdge };
    const a = sampleHalfEdgeAtParameters(railA, [u])[0];
    const b = sampleHalfEdgeAtParameters(railB, [resolveRailBFlip(railA, railB) ? 1 - u : u])[0];
    return a.multiplyScalar(1 - v).addScaledVector(b, v);
}

/** A 5 × 5 grid of `(u, v)` inside the unit square. */
const GRID = Array.from({ length: 25 }, (_, i) => [0.1 + 0.2 * (i % 5), 0.1 + 0.2 * Math.floor(i / 5)] as const);

/** A closed mesh's volume by the divergence theorem over the kernel's own faces. */
function kernelVolume(mesh: HalfEdgeMesh): number {
    const o = new Vector3();
    let v = 0;
    for (const f of mesh.faces.values()) if (f.outerLoop) v += computeFaceFlux(mesh, f, o);
    return v / 3;
}

function cylinder(r: number, h: number, c = new Vector3(), axis = new Vector3(0, 0, 1)): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face } = mesh.makeCircleEdge(c, r, axis);
    const twin = face.outerLoop!.twin!;
    mesh.extrudeFace(face, h);
    closeBottomFromNullFaceLoop(mesh, twin);
    return mesh;
}

function box(min: Vector3, max: Vector3): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min, max });
    return m;
}

const count = (text: string, type: string) => readStepFile(text).ofType(type).length;

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadRadialRing()]);
});

describe('Part 21 text', () => {
    it('writes reals with a dot and round-trips them', () => {
        expect(stepReal(0)).toBe('0.');
        expect(stepReal(1)).toBe('1.');
        expect(stepReal(-2.5)).toBe('-2.5');
        expect(stepReal(1e-7)).toBe('1.E-7');
        expect(stepReal(1.5e21)).toBe('1.5E+21');
        for (const x of [Math.PI, 1 / 3, -1e-12, 123456.789]) expect(Number(stepReal(x).replace('.E', 'E'))).toBe(x);
    });
    it('escapes strings', () => {
        expect(stepString("it's")).toBe("'it''s'");
        expect(stepString('a\\b')).toBe("'a\\\\b'");
        expect(stepString('café')).toBe("'caf\\X2\\00E9\\X0\\'");
    });
});

describe('curves as NURBS', () => {
    it('a conic is on its circle at every parameter, and ends at its ends', () => {
        const arc = { type: 'arc' as const, center: new Vector3(1, 2, 3), normal: new Vector3(0, 0, 1), radius: 2, startAngle: 0.3, sweepAngle: 4.1, refAxis: new Vector3(1, 0, 0) };
        const n = curveNurbs(arc)!;
        for (let i = 0; i <= 50; i++) expect(evalNurbs(n, i / 50).distanceTo(arc.center)).toBeCloseTo(2, 12);
        expect(evalNurbs(n, 0).distanceTo(pointOnArc(arc, 0))).toBeLessThan(1e-12);
        expect(evalNurbs(n, 1).distanceTo(pointOnArc(arc, 1))).toBeLessThan(1e-12);
    });
    it('pairs conics of one sweep and Béziers exactly, and refuses a conic against a line', () => {
        const c1 = conicNurbs(new Vector3(), new Vector3(1, 0, 0), new Vector3(0, 1, 0), 0, 2);
        const c2 = conicNurbs(new Vector3(0, 0, 1), new Vector3(2, 0, 0), new Vector3(0, 2, 0), 0.5, 2);
        expect(compatibleRails(c1, c2)).not.toBeNull();
        const c3 = conicNurbs(new Vector3(), new Vector3(1, 0, 0), new Vector3(0, 1, 0), 0, 2.5);
        expect(compatibleRails(c1, c3)).toBeNull();
        const line = curveNurbs({ type: 'line' }, [new Vector3(), new Vector3(1, 0, 0)])!;
        const bez = curveNurbs({ type: 'bezier-cubic', controls: [new Vector3(), new Vector3(0, 1, 0), new Vector3(1, 1, 0), new Vector3(1, 0, 0)] })!;
        const pair = compatibleRails(line, bez)!;
        expect(pair[0].degree).toBe(3);
        // Degree elevation keeps the line's parameter.
        for (const t of [0.1, 0.5, 0.9]) expect(evalNurbs(pair[0], t).distanceTo(new Vector3(t, 0, 0))).toBeLessThan(1e-14);
        expect(compatibleRails(line, c1)).toBeNull();
    });
    it('fits a helix within the tolerance', () => {
        const at = (t: number) => new Vector3(Math.cos(6 * t), Math.sin(6 * t), t);
        const fit = fitCurve(at, 1e-9);
        expect(fit.error).toBeLessThanOrEqual(1e-9);
        for (let i = 0; i <= 200; i++) expect(evalNurbs(fit.nurbs, i / 200).distanceTo(at(i / 200))).toBeLessThan(2e-9);
    });
});

describe('meshes as B-rep', () => {
    it('a box is one solid of six planes', () => {
        const r = exportPlacements([{ mesh: box(new Vector3(), new Vector3(2, 3, 4)), world: new Matrix4() }], opts);
        expect(r.summary).toMatchObject({ solids: 1, sheets: 0, faces: { exact: 6, skipped: 0 } });
        expect(count(r.text, 'PLANE')).toBe(6);
        expect(count(r.text, 'MANIFOLD_SOLID_BREP')).toBe(1);
        expect(count(r.text, 'VERTEX_POINT')).toBe(8);
        expect(count(r.text, 'EDGE_CURVE')).toBe(12);
        expect(readStepFile(r.text).schemas[0]).toMatch(/^AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF/);
        corpus('box', r, { volume: 24, solids: 1 });
    });
    it('a cylinder keeps its circles and its wall', () => {
        const r = exportPlacements([{ mesh: cylinder(1, 2), world: new Matrix4() }], opts);
        expect(r.summary).toMatchObject({ solids: 1, faces: { exact: 3, skipped: 0 }, edges: { fitted: 0, sampled: 0 } });
        expect(count(r.text, 'CIRCLE')).toBe(2);
        expect(count(r.text, 'PLANE')).toBe(2);
        corpus('cylinder', r, { volume: 2 * Math.PI, solids: 1 });
    });
    it('a prism with an arc side and a Bézier side is exact', () => {
        const m = new HalfEdgeMesh();
        const line = { type: 'line' } as const;
        addCurvedPolygonPrismShell(
            m,
            [new Vector3(-1, -1, 0), new Vector3(1, -1, 0), new Vector3(1, 1, 0), new Vector3(-1, 1, 0)],
            [line,
                { type: 'arc', center: [1, 0, 0], normal: [0, 0, 1], radius: 1, startAngle: 0, sweepAngle: Math.PI, refAxis: [0, -1, 0] },
                line,
                { type: 'bezier-cubic', controls: [[-1, 1, 0], [-1.8, 0.5, 0], [-0.6, -0.5, 0], [-1, -1, 0]] },
            ] as never,
            1.5,
        );
        const r = exportPlacements([{ mesh: m, world: new Matrix4() }], opts);
        expect(r.summary).toMatchObject({ solids: 1, faces: { exact: 6, skipped: 0 } });
        // Square 4, the half disc π/2, and the Bézier's bulge past the
        // chord x = −1 (0.21, by quadrature of ∮ x dy along the curve).
        corpus('prism', r, { volume: 1.5 * (4 + Math.PI / 2 + 0.21), solids: 1 });
    });
    it('a lone face is a sheet', () => {
        const m = new HalfEdgeMesh();
        m.makeCircleEdge(new Vector3(), 1, new Vector3(0, 0, 1));
        const r = exportPlacements([{ mesh: m, world: new Matrix4() }], opts);
        expect(r.summary).toMatchObject({ solids: 0, sheets: 1 });
        expect(count(r.text, 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION')).toBe(1);
        corpus('disc-sheet', r, { solids: 0, sheets: 1 });
    });
    it('AP214 on request', () => {
        const r = exportPlacements([{ mesh: box(new Vector3(), new Vector3(1, 1, 1)), world: new Matrix4() }], { ...opts, schema: 'ap214' });
        expect(readStepFile(r.text).schemas[0]).toMatch(/^AUTOMOTIVE_DESIGN/);
    });
});

describe('ADR-134 D3: cylinders and cones as analytic surfaces', () => {
    /**
     * A trapezoid in the xz plane turned about z: a cylinder inside, a cone
     * outside, two flat rings. Wound so the raw revolve faces out (the verb
     * orients either winding; the kernel call keeps the profile's).
     */
    function frustumRing(): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        const face = handFace(mesh, [new Vector3(1, 0, 1), new Vector3(1.5, 0, 1), new Vector3(2, 0, 0), new Vector3(1, 0, 0)], () => ({ kind: 'planar' }));
        revolve(mesh, { kind: 'face', face }, { origin: new Vector3(), direction: new Vector3(0, 0, 1) }, revolveSweepOfDegrees(360));
        return mesh;
    }
    // π ∫₀¹ ((2 − z/2)² − 1) dz
    const VOLUME = Math.PI * ((8 - 1.5 ** 3) / 1.5 - 1);

    it('a cylinder is written as a CYLINDRICAL_SURFACE and reads back the same', async () => {
        const r = exportPlacements([{ mesh: cylinder(1, 2), world: new Matrix4() }], opts);
        expect(r.summary).toMatchObject({ analytic: 1, faces: { exact: 3, fitted: 0 } });
        expect(count(r.text, 'CYLINDRICAL_SURFACE')).toBe(1);
        expect(count(r.text, 'B_SPLINE_SURFACE_WITH_KNOTS')).toBe(0);
        const back = await readStep(new TextEncoder().encode(r.text));
        expect(back.ok).toBe(true);
        if (!back.ok) return;
        expect(back.bodies).toHaveLength(1);
        expect(Math.abs(kernelVolume(meshOf(back.bodies[0].model)) - 2 * Math.PI)).toBeLessThan(1e-9);
        corpus('analytic-cylinder', r, { volume: 2 * Math.PI, solids: 1, surfaces: { cylinder: 1, plane: 2, bspline: 0 } });
    });

    it('a revolved trapezoid: its cylinder and its cone, placed under a rotation and a uniform scale, in mm', async () => {
        // A quarter-turn per station: each of the four profile sides is four faces.
        const mesh = frustumRing();
        expect(mesh.faces.size).toBe(16);
        expect(Math.abs(kernelVolume(mesh) - VOLUME)).toBeLessThan(1e-9);
        const world = new Matrix4().compose(new Vector3(3, -1, 2), new Quaternion().setFromAxisAngle(new Vector3(1, 1, 0).normalize(), 0.7), new Vector3(2, 2, 2));
        const r = exportPlacements([{ mesh, world }], { ...opts, units: 'mm' });
        expect(r.summary).toMatchObject({ analytic: 8, faces: { exact: 16, fitted: 0, skipped: 0 } });
        expect(count(r.text, 'CYLINDRICAL_SURFACE')).toBe(4);
        expect(count(r.text, 'CONICAL_SURFACE')).toBe(4);
        expect(count(r.text, 'PLANE')).toBe(8);
        const back = await readStep(new TextEncoder().encode(r.text));
        expect(back.ok).toBe(true);
        if (!back.ok) return;
        expect(back.unit).toBe('mm');
        expect(back.bodies).toHaveLength(1);
        const body = back.bodies[0];
        const at = back.placements.find((q) => q.bodyId === body.id);
        const got = kernelVolume(meshOf(body.model)) * (at ? new Matrix4().fromArray(at.matrix).determinant() : 1);
        expect(Math.abs(got - 8 * VOLUME) / (8 * VOLUME)).toBeLessThan(1e-9);
        corpus('analytic-cone', r, { volume: 8 * VOLUME, solids: 1, surfaces: { cylinder: 4, cone: 4, plane: 8, bspline: 0 } });
    });

    it('rails that disagree by float noise are still a cylinder; a real twist is not', () => {
        // An imported cylinder's two rims, as NIST CTC 04's: sweeps 1.4e-10 rad apart.
        const arc = (z: number, start: number, sweep: number) => ({
            type: 'arc' as const, center: new Vector3(0.1, 0.2, z), normal: new Vector3(0, 0, 1), radius: 0.006,
            startAngle: start, sweepAngle: sweep, refAxis: new Vector3(1, 0, 0),
        });
        const sheet = (b: ReturnType<typeof arc>) => {
            const mesh = new HalfEdgeMesh();
            const rails = { railA: arc(0, 0.5, -Math.PI), railB: b };
            const at = (u: number, v: number) => railPairPoint(rails, u, v);
            handFace(mesh, [at(0, 0), at(1, 0), at(1, 1), at(0, 1)], () => ({ kind: 'trimmed-rail', rails, sourceKind: 'ruled' }));
            return exportPlacements([{ mesh, world: new Matrix4() }], opts);
        };
        const noisy = sheet(arc(0.02, 0.5 + 1e-10, -Math.PI - 1.4e-10));
        expect(noisy.summary.analytic).toBe(1);
        expect(count(noisy.text, 'CYLINDRICAL_SURFACE')).toBe(1);
        const twisted = sheet(arc(0.02, 0.5 + 1e-3, -Math.PI));
        expect(twisted.summary.analytic).toBe(0);
        expect(count(twisted.text, 'CYLINDRICAL_SURFACE')).toBe(0);
    });

    it('mirrored: still a cylinder and a cone, facing out', async () => {
        const r = exportPlacements([{ mesh: frustumRing(), world: new Matrix4().makeScale(-1, 1, 1) }], opts);
        expect(r.summary).toMatchObject({ analytic: 8, faces: { exact: 16, fitted: 0 } });
        const back = await readStep(new TextEncoder().encode(r.text));
        expect(back.ok).toBe(true);
        if (!back.ok) return;
        expect(Math.abs(kernelVolume(meshOf(back.bodies[0].model)) - VOLUME) / VOLUME).toBeLessThan(1e-9);
        corpus('analytic-cone-mirrored', r, { volume: VOLUME, solids: 1, surfaces: { cylinder: 4, cone: 4, plane: 8, bspline: 0 } });
    });
});

describe('ADR-126 D8: a tolerant body', () => {
    const uncertainties = (text: string) => [...text.matchAll(/UNCERTAINTY_MEASURE_WITH_UNIT\(LENGTH_MEASURE\(([^)]+)\)/g)].map((m) => Number(m[1]));
    const tolerantBox = () => {
        const mesh = box(new Vector3(), new Vector3(2, 3, 4));
        const h = [...mesh.halfEdges.values()].find((e) => e.face && e.twin?.face)!;
        setEdgeTolerance(h, 2e-6);
        setVertexTolerance(h.vertex, 3e-6);
        return mesh;
    };

    it('an exact body is in the file context alone', () => {
        const r = exportPlacements([{ mesh: box(new Vector3(), new Vector3(2, 3, 4)), world: new Matrix4() }], opts);
        expect(uncertainties(r.text)).toEqual([r.summary.tolerance]);
        expect(r.summary.tolerant).toBe(0);
    });

    it('a tolerant body is in a context of its own, its uncertainty the largest tolerance as placed', () => {
        const r = exportPlacements([{ mesh: tolerantBox(), world: new Matrix4() }], opts);
        expect(uncertainties(r.text)).toEqual([r.summary.tolerance, 3e-6]);
        expect(r.summary.tolerant).toBe(1);
        expect(describeStepSummary(r.summary)).toContain('1 part with imported tolerant edges written with its largest tolerance as uncertainty.');
        expect(r.text).toMatch(new RegExp(`ADVANCED_BREP_SHAPE_REPRESENTATION\\('Test',\\([^)]*\\),#${contextId(r.text, 3e-6)}\\)`));
        corpus('tolerant-box', r, { volume: 24, solids: 1 });

        const mm = exportPlacements([{ mesh: tolerantBox(), world: new Matrix4().makeScale(2, 2, 2) }], { ...opts, units: 'mm' });
        expect(uncertainties(mm.text)).toContain(6e-3);
    });
});

/** The id of the representation context whose uncertainty is `u`. */
function contextId(text: string, u: number): string {
    const unc = [...text.matchAll(/#(\d+)=UNCERTAINTY_MEASURE_WITH_UNIT\(LENGTH_MEASURE\(([^)]+)\)/g)].find((m) => Number(m[2]) === u)![1];
    return text.match(new RegExp(`#(\\d+)=\\(GEOMETRIC_REPRESENTATION_CONTEXT\\(3\\)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT\\(\\(#${unc}\\)\\)`))![1];
}

describe('placements', () => {
    const placed = (world: Matrix4) => exportPlacements([{ mesh: cylinder(1, 2), world }], opts);
    it('rotated, moved and scaled uniformly: circles stay circles', () => {
        const w = new Matrix4().compose(new Vector3(5, -3, 2), new Quaternion().setFromAxisAngle(new Vector3(1, 1, 0).normalize(), 0.8), new Vector3(2, 2, 2));
        const r = placed(w);
        expect(count(r.text, 'CIRCLE')).toBe(2);
        corpus('cylinder-rotated-scaled', r, { volume: 2 * Math.PI * 8, solids: 1 });
    });
    it('mirrored: loops turn round, the solid stays outward', () => {
        const r = placed(new Matrix4().makeScale(-1, 1, 1));
        corpus('cylinder-mirrored', r, { volume: 2 * Math.PI, solids: 1 });
        const b = exportPlacements([{ mesh: box(new Vector3(), new Vector3(2, 3, 4)), world: new Matrix4().makeScale(1, -1, 1) }], opts);
        corpus('box-mirrored', b, { volume: 24, solids: 1 });
    });
    it('stretched: circles become rational B-splines', () => {
        const r = placed(new Matrix4().makeScale(3, 1, 1));
        expect(count(r.text, 'CIRCLE')).toBe(0);
        corpus('cylinder-stretched', r, { volume: 2 * Math.PI * 3, solids: 1 });
    });
});

describe('the scene graph', () => {
    function scene(): StepTree {
        const sg = new StepTree();
        sg.addChild(sg.rootDefinitionId, placed(sg.createDefinition(box(new Vector3(), new Vector3(1, 1, 1)), 'A'), 'A', new Matrix4()));
        sg.addChild(sg.rootDefinitionId, placed(sg.createDefinition(box(new Vector3(), new Vector3(1, 1, 1)), 'B'), 'B', new Matrix4().makeTranslation(3, 0, 0)));
        return sg;
    }
    it('every placed Context, at its placement', () => {
        const r = exportStep(scene(), opts);
        expect(r.summary.solids).toBe(2);
        const xs = readStepFile(r.text).ofType('VERTEX_POINT').length;
        expect(xs).toBe(16);
        expect(describeStepSummary(r.summary)).toBe('STEP export: 2 solids, 12 faces, an assembly of 2 parts, in meters.');
        corpus('scene-two-boxes', r, { volume: 2, solids: 2 });
    });

    it('a Context nothing cuts is written from its own meshes, never composed', () => {
        const sg = new StepTree();
        // Two overlapping solids: their composite (a union) is what the
        // viewport draws, and is not what is written.
        for (const x of [0, 0.5]) {
            sg.addChild(sg.rootDefinitionId, placed(sg.createDefinition(box(new Vector3(), new Vector3(1, 1, 1)), 'B'), 'b', new Matrix4().makeTranslation(x, 0, 0)));
        }
        const placements = stepPlacements(sg);
        expect(placements.map((p) => p.world.elements[12])).toEqual([0, 0.5]);
        expect(exportStep(sg, opts).summary.solids).toBe(2);
        expect(sg.composed).toBe(0);
    });
});

describe('Phase 2: fitted surfaces, tangent developables, offset patches', () => {
    it('a ruled face between an arc and a line is fitted on shared knots, its rulings kept', () => {
        const mesh = new HalfEdgeMesh();
        const P = [new Vector3(1, 0, 0), new Vector3(-1, 0, 0), new Vector3(-1, 0, 1.5), new Vector3(1, 0, 1.5)];
        const arc = { type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: 1, startAngle: 0, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0) } as EdgeCurve;
        const line = { type: 'line' } as EdgeCurve;
        const face = handFace(mesh, P, (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }), { curves: [arc, line, line, line] });
        const r = exportPlacements([{ mesh, world: new Matrix4() }], opts);
        expect(r.summary).toMatchObject({ solids: 0, sheets: 1, faces: { exact: 0, fitted: 1, skipped: 0 } });
        expect(r.summary.worstFit).toBeLessThanOrEqual(r.summary.tolerance);
        expect(describeStepSummary(r.summary)).toMatch(/1 surface with no exact form fitted within/);
        corpus('ruled-arc-line', r, {
            solids: 0, sheets: 1, area: computeFaceSurfaceArea(mesh, face),
            points: GRID.map(([u, v]) => ruledPoint(face, u, v)),
        });
    });

    it('a tangent developable: exact over a cubic Bézier and over a rational one', () => {
        const bez: BezierCurve = { type: 'bezier-cubic', controls: [new Vector3(0, 0, 0), new Vector3(1, 0.8, 0.2), new Vector3(2, 0.3, 1.1), new Vector3(3, 1.2, 1.5)] };
        const rat: RationalBezierCubic = { type: 'rational-bezier-cubic', controls: bez.controls, weights: [1, 1.6, 0.7, 1] };
        for (const [name, directrix, kind] of [['td-bezier', bez, 'exact'], ['td-rational', rat, 'exact']] as const) {
            const mesh = new HalfEdgeMesh();
            const face = mesh.makeTangentDevelopableFace(directrix, [0.3, 1.2])!;
            const r = exportPlacements([{ mesh, world: new Matrix4() }], opts);
            expect(r.summary.faces).toMatchObject({ [kind]: 1, skipped: 0 });
            expect(r.summary.worstFit).toBeLessThanOrEqual(r.summary.tolerance);
            const g = face.surface as Parameters<typeof gridPoint>[0];
            corpus(name, r, { solids: 0, sheets: 1, points: GRID.map(([u, v]) => gridPoint(g, u, 0.3 + 0.9 * v)) });
        }
    });

    it('a disc bumped out of a cylinder: the cap on the coaxial cylinder, the bump wall fitted', () => {
        const c = HOSTS[0];
        const w = c.make();
        const { disc } = imprint(w, c.center, c.r);
        const { cap, wall } = bump(w.mesh, disc, c.d);
        expect(cap.surface).toMatchObject({ kind: 'host-patch', offset: c.d });
        const r = exportPlacements([{ mesh: w.mesh, world: new Matrix4() }], opts);
        expect(r.summary).toMatchObject({ solids: 1, sheets: 0, faces: { skipped: 0 } });
        expect(r.summary.faces.fitted).toBeGreaterThanOrEqual(1);
        // The cap's surface is the wall lifted by d, exactly: a rail pair
        // of circles (no OFFSET_SURFACE, which readers need a C¹ basis for).
        expect(count(r.text, 'OFFSET_SURFACE')).toBe(0);
        expect(r.summary.worstFit).toBeLessThanOrEqual(r.summary.tolerance);
        corpus('cylinder-bump', r, {
            volume: kernelVolume(w.mesh), solids: 1,
            points: GRID.map(([u, v]) => ruledPoint(wall, u, v)),
        });
        // Placed mirrored, the offset turns with the wall.
        const m = exportPlacements([{ mesh: w.mesh, world: new Matrix4().makeScale(-1, 1, 1) }], opts);
        corpus('cylinder-bump-mirrored', m, { volume: kernelVolume(w.mesh), solids: 1 });
    });
});

describe('Phase 3: an offset patch on a wall that is not a cylinder or cone', () => {
    const cases: [string, (f: typeof FRAMES[number]) => GWall, number, number, boolean][] = [
        ['band-tilted', (f) => tiltedBand(f), 1.5, 1, true],
        ['bezier-sheet', bezierSheet, 0.7, 0.2, false],
    ];
    for (const [name, make, r, d, solid] of cases) {
        it(`${name}: the cap fitted on S + d·N within the tolerance`, () => {
            const f = FRAMES[1];
            const w = make(f);
            const { disc } = imprintDevelopedCircle(w.mesh, w.host, w.center, r * f.k);
            const out: { topFace?: Face } = {};
            w.mesh.extrudeFace(disc, d * f.k, out);
            const cap = out.topFace!;
            expect(cap.surface).toMatchObject({ kind: 'host-patch' });
            const res = exportPlacements([{ mesh: w.mesh, world: new Matrix4() }], opts);
            expect(res.summary.faces.skipped).toBe(0);
            // A Bézier host is one span, so C¹: the cap is an OFFSET_SURFACE of it, exactly.
            // A tilted band's rails are not coaxial: its host is fitted, and so is the cap.
            expect(res.summary.offsetSurfaces).toBe(solid ? 0 : 1);
            expect(count(res.text, 'OFFSET_SURFACE')).toBe(solid ? 0 : 1);
            expect(res.summary.worstFit).toBeLessThanOrEqual(res.summary.tolerance);
            // Truth from the test chart, not the writer's: points of the
            // disc lifted along the chart's own front normal.
            const [cu, cv] = w.center;
            const points = [-0.02, 0, 0.02].flatMap((du) => [-0.02, 0, 0.02].map((dv) =>
                chartPoint(w.host, cu + du, cv + dv).addScaledVector(chartNormal(w.host, cu + du, cv + dv), d * f.k)));
            corpus(`offset-${name}`, res, {
                solids: solid ? 1 : 0, sheets: solid ? 0 : 1,
                ...(solid ? { volume: kernelVolume(w.mesh) } : {}),
                points,
            });
        });
    }
});

describe('an offset cap on a Bézier sheet, mirrored: the OFFSET_SURFACE distance turns with the basis', () => {
    it('OCCT finds the kernel\'s lifted points on the mirrored cap', () => {
        const f = FRAMES[1];
        const w = bezierSheet(f);
        const { disc } = imprintDevelopedCircle(w.mesh, w.host, w.center, 0.7 * f.k);
        w.mesh.extrudeFace(disc, 0.2 * f.k, {});
        const world = new Matrix4().makeScale(-1, 1, 1);
        const res = exportPlacements([{ mesh: w.mesh, world }], opts);
        expect(res.summary.offsetSurfaces).toBe(1);
        const [cu, cv] = w.center;
        const points = [-0.02, 0, 0.02].flatMap((du) => [-0.02, 0, 0.02].map((dv) =>
            chartPoint(w.host, cu + du, cv + dv).addScaledVector(chartNormal(w.host, cu + du, cv + dv), 0.2 * f.k).applyMatrix4(world)));
        corpus('offset-bezier-sheet-mirrored', res, { solids: 0, sheets: 1, points });
    });
});

describe('an Offset wall on a lone developable sheet: its cap an OFFSET_SURFACE of the sheet', () => {
    const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
    const cubic = (p: Vector3[]): BezierCurve => ({ type: 'bezier-cubic', controls: p as BezierCurve['controls'] });
    const RAIL = [v(0, 0, 0), v(1, 2, 0), v(2, 2, 0), v(3, 0, 0)];
    /** A developable Bézier sheet between `RAIL` and its `partner`, walled at `d`. */
    const sheet = (partner: (p: Vector3) => Vector3, d: number) => () => {
        const mesh = new HalfEdgeMesh();
        const a = cubic(RAIL.map((p) => p.clone()));
        const b = cubic(RAIL.map(partner));
        const ra = mesh.makeBezierEdge(mesh.addVertex(a.controls[0].clone()), mesh.addVertex(a.controls[3].clone()), a)!;
        const rb = mesh.makeBezierEdge(mesh.addVertex(b.controls[3].clone()), mesh.addVertex(b.controls[0].clone()), b)!;
        offsetWall(mesh, [mesh.makeDevelopableBezierFace(ra, rb)!], d);
        return { mesh, d };
    };
    // Faces written fitted: the two walls from a rail to its offset curve,
    // which have no exact form, unless they lie flat (a cylinder sheet's
    // walls, square to its rulings, lie in the rails' planes).
    const cases: [string, () => { mesh: HalfEdgeMesh; d: number }, number][] = [
        ['bezier-cylinder', sheet((p) => p.clone().add(v(0, 0, 1)), 0.2), 0],
        ['bezier-cone', sheet((p) => v(1.5, 0.5, 4).lerp(p, 0.7), 0.1), 2],
        // A curve that leaves its plane: a planar curve's tangent developable is that plane, written as one.
        ['tangent-developable', () => {
            const mesh = new HalfEdgeMesh();
            offsetWall(mesh, [mesh.makeTangentDevelopableFace(cubic([v(0, 0, 0), v(1, 0.5, 1), v(2, 1, 0.5), v(3, 0, 0)]), [0.2, 0.8])!], 0.05);
            return { mesh, d: 0.05 };
        }, 2],
    ];
    /** Points of the cap from the sheet's own rail pair: `S + d·N`, the kernel's chart, not the writer's. */
    const capPoints = (mesh: HalfEdgeMesh, d: number): Vector3[] => {
        const cap = [...mesh.faces.values()].map((f) => f.surface).find((s) =>
            s.kind === 'trimmed-rail' && s.rails.railA.type === 'trim-rim' && s.rails.railB.type === 'trim-rim' && s.rails.railA.offset === d && s.rails.railB.offset === d);
        if (cap?.kind !== 'trimmed-rail' || cap.rails.railA.type !== 'trim-rim') throw new Error('no cap');
        const host = cap.rails.railA.host;
        return [0.1, 0.5, 0.9].flatMap((u) => [0.2, 0.5, 0.8].map((w) => railPairPoint(host, u, w).addScaledVector(railPairNormal(host, u, w), d)));
    };
    for (const [name, make, fitted] of cases) {
        it(`${name}: the cap is written by reference, OCCT finds the kernel's lifted points on it, our reader the same volume`, async () => {
            const { mesh, d } = make();
            const world = new Matrix4().compose(new Vector3(3, -1, 2), new Quaternion().setFromAxisAngle(new Vector3(1, 1, 0).normalize(), 0.7), new Vector3(2, 2, 2));
            const r = exportPlacements([{ mesh, world }], { ...opts, units: 'mm' });
            // The two ends are flat, the sheet and its cap exact.
            expect(r.summary).toMatchObject({ offsetSurfaces: 1, faces: { exact: 6 - fitted, fitted, skipped: 0 } });
            expect(count(r.text, 'PLANE')).toBe(fitted ? 2 : 4);
            expect(count(r.text, 'OFFSET_SURFACE')).toBe(1);
            const volume = kernelVolume(mesh) * 8;
            corpus(`offset-wall-${name}`, r, { solids: 1, volume, points: capPoints(mesh, d).map((p) => p.applyMatrix4(world)) });
            const back = await readStep(new TextEncoder().encode(r.text));
            if (!back.ok) throw new Error(`${name}: ${back.error.message}`);
            expect(back.bodies).toHaveLength(1);
            // Read back in meters, as the kernel's lengths are. Our reader
            // re-fits the offset as a cubic within its own tolerance
            // (stepOffsetSurface), so the volume moves at a part in 10⁶.
            expect(kernelVolume(meshOf(back.bodies[0].model)) / volume - 1).toBeCloseTo(0, 5);
        });
    }
});

describe('Phase 2: edges of three or more faces (ADR-110)', () => {
    const f = RADIAL_FRAMES['rotated, off the origin'];
    const want: Record<string, { solids: number; sheets: number; volume: number }> = {
        'a box with a fin on one edge': { solids: 1, sheets: 1, volume: 8 },
        'a 2 × 1 × 1 box with an inner wall': { solids: 2, sheets: 0, volume: 2 },
        'two boxes sharing an edge': { solids: 2, sheets: 0, volume: 2 },
    };
    for (const [fixture, w] of Object.entries(want)) {
        it(`${fixture}: each cell a solid, every use of an edge one EDGE_CURVE`, () => {
            const { mesh } = RADIAL_FIXTURES[fixture](f);
            const r = exportPlacements([{ mesh, world: new Matrix4() }], opts);
            expect(r.summary).toMatchObject({ solids: w.solids, sheets: w.sheets, faces: { skipped: 0 } });
            const slug = fixture.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
            corpus(`radial-${slug}`, r, { solids: w.solids, sheets: w.sheets, volume: w.volume * f.s ** 3 });
        });
    }
});

describe('Phase 3: assemblies, units and colors', () => {
    /** An asymmetric box, so a wrong rotation shows. */
    const brick = () => box(new Vector3(), new Vector3(1, 2, 3));
    /** The center of each face of the brick, placed by `m`. */
    const brickPoints = (m: Matrix4) => [
        [0.5, 1, 0], [0.5, 1, 3], [0, 1, 1.5], [1, 1, 1.5], [0.5, 0, 1.5], [0.5, 2, 1.5],
    ].map(([x, y, z]) => new Vector3(x, y, z).applyMatrix4(m));

    /**
     * The model's own brick; a Brick placed twice (once turned); a Pair
     * holding two Bricks, placed once turned and lifted.
     */
    function tree(): { sg: StepTree; points: Vector3[]; worlds: Matrix4[] } {
        const sg = new StepTree(brick());
        const brickId = sg.createDefinition(brick(), 'Brick');
        const pairId = sg.createDefinition(new HalfEdgeMesh(), 'Pair');
        const a = place(new Vector3(5, 0, 0));
        const b = place(new Vector3(10, 1, 0), Math.PI / 2);
        const inPair = [place(new Vector3()), place(new Vector3(0, 4, 0), Math.PI)];
        const pair = place(new Vector3(-6, 2, 1), -Math.PI / 3);
        sg.addChild(sg.rootDefinitionId, placed(brickId, 'Brick A', a));
        sg.addChild(sg.rootDefinitionId, placed(brickId, 'Brick B', b));
        for (const [i, m] of inPair.entries()) sg.addChild(pairId, placed(brickId, `Pair brick ${i + 1}`, m));
        sg.addChild(sg.rootDefinitionId, placed(pairId, 'Pair', pair));
        const worlds = [new Matrix4(), a, b, ...inPair.map((m) => pair.clone().multiply(m))];
        return { sg, worlds, points: worlds.flatMap(brickPoints) };
    }

    it('each Context a product written once, each instance an occurrence at its placement (D6)', () => {
        const { sg, worlds, points } = tree();
        const r = exportStep(sg, opts);
        const file = readStepFile(r.text);
        // Model (assembly), Model's own brick, Brick, Pair: four products;
        // Brick's B-rep is written once for its four placements.
        expect(file.ofType('PRODUCT').length).toBe(4);
        expect(file.ofType('MANIFOLD_SOLID_BREP').length).toBe(2);
        expect(file.ofType('NEXT_ASSEMBLY_USAGE_OCCURRENCE').length).toBe(6);
        expect(r.summary).toMatchObject({ solids: 2, parts: 2, occurrences: 6, baked: 0 });
        expect(r.text).toContain("PRODUCT('Brick','Brick'");
        expect(r.text).toContain("'Brick B'");
        corpus('assembly-tree', r, { solids: worlds.length, volume: 6 * worlds.length, points, components: 6 });
    });

    it('flat: every solid in world coordinates, one product', () => {
        const { sg, worlds, points } = tree();
        const r = exportStep(sg, { ...opts, structure: 'flat' });
        expect(readStepFile(r.text).ofType('PRODUCT').length).toBe(1);
        expect(r.summary).toMatchObject({ solids: worlds.length, occurrences: 0 });
        corpus('assembly-flat', r, { solids: worlds.length, volume: 6 * worlds.length, points, components: 0 });
    });

    it('a mirrored or scaled instance is baked into a part of its own', () => {
        const sg = new StepTree();
        const brickId = sg.createDefinition(brick(), 'Brick');
        const plain = place(new Vector3(-3, 0, 0));
        const mirrored = place(new Vector3(3, 0, 0), 0.4, new Vector3(-1, 1, 1));
        const stretched = place(new Vector3(0, 5, 0), 0, new Vector3(2, 1, 1));
        sg.addChild(sg.rootDefinitionId, placed(brickId, 'Plain', plain));
        sg.addChild(sg.rootDefinitionId, placed(brickId, 'Mirrored', mirrored));
        sg.addChild(sg.rootDefinitionId, placed(brickId, 'Stretched', stretched));
        const r = exportStep(sg, opts);
        expect(r.summary).toMatchObject({ solids: 3, parts: 3, occurrences: 3, baked: 2 });
        expect(describeStepSummary(r.summary)).toContain('2 scaled or mirrored copies written as their own parts.');
        corpus('assembly-baked', r, {
            solids: 3, volume: 6 + 6 + 12, components: 3,
            points: [plain, mirrored, stretched].flatMap(brickPoints),
        });
    });

    it('lengths in the document unit: SI millimeters, inches as a conversion-based unit (D7)', () => {
        for (const units of ['mm', 'in', 'ft'] as const) {
            const r = exportStep(tree().sg, { ...opts, units });
            expect(r.summary.units).toBe(units);
            corpus(`units-${units}`, r, { solids: 5, volume: 30, points: tree().points });
        }
        const mm = exportStep(tree().sg, { ...opts, units: 'mm' }).text;
        expect(mm).toContain('SI_UNIT(.MILLI.,.METRE.)');
        expect(mm).toContain(`CARTESIAN_POINT('',(${stepReal(1000)},${stepReal(2000)},${stepReal(3000)}))`);
        const inch = exportStep(tree().sg, { ...opts, units: 'in' });
        expect(inch.text).toContain("CONVERSION_BASED_UNIT('INCH'");
        expect(inch.text).toContain('LENGTH_MEASURE(25.4)');
        expect(describeStepSummary(inch.summary)).toContain(', in inches.');
        // The tolerance is stated in the file's unit, and reported in meters.
        expect(inch.summary.tolerance).toBe(exportStep(tree().sg, opts).summary.tolerance);
    });

    it('a face color is a STYLED_ITEM with its COLOUR_RGB, one style per color (D7)', () => {
        const mesh = brick();
        const faces = [...mesh.faces.values()];
        mesh.setFaceColor(faces[0].id, '#ff0000');
        mesh.setFaceColor(faces[1].id, '#ff0000');
        mesh.setFaceColor(faces[2].id, 'rgb(0, 128, 255)');
        const r = exportPlacements([{ mesh, world: new Matrix4() }], opts);
        const file = readStepFile(r.text);
        expect(file.ofType('STYLED_ITEM').length).toBe(3);
        expect(file.ofType('COLOUR_RGB').length).toBe(2);
        expect(r.text).toContain(`COLOUR_RGB('',1.,0.,0.)`);
        expect(r.text).toContain(`COLOUR_RGB('',0.,${stepReal(128 / 255)},1.)`);
        expect(file.ofType('MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION').length).toBe(1);
        corpus('colors', r, { solids: 1, volume: 6, colors: [[1, 0, 0], [0, 128 / 255, 1]] });
    });
});
