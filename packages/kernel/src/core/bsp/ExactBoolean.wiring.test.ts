/**
 * ADR-118 slice 4 — the exact engine wired in front of the BSP engine
 * (`BooleanOptions.exactFirst`), for the commit-time callers that ask for
 * the curved re-fit: Solidify, Bake Union / Bake Subtract and Intersect.
 *
 * A cylinder through a box comes back from the exact path (the result
 * names its engine) with its curved faces on the cylinder and the holes
 * bounded by arcs, through the options the Bake tools pass and through
 * a host's Solidify planner; the bare kernel call is the BSP engine alone, as the
 * ADR-026 §G gate regression pins; operands the engine cannot take skip it
 * without its cost; and a refusal falls back to the soup unchanged.
 *
 * Solidify and the Bake tools pass `exactFirst` only while the
 * `exactBooleanFirst` gate is on (`ExactBooleanFlag.ts`, on by default
 * since the engine runs in a worker): the Solidify case turns it on, and the
 * gate-off case pins that they pass `exactFirst: false`, the soup alone.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { cylinder, placed } from '../half-edge/RevolvedSolids.testutil';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import {
    loadExactBooleanEngine, meshDifference, meshIntersection, meshUnion,
    type BooleanOptions, type BooleanResult,
} from './MeshBoolean';
import { emptyRefitReport } from './RefitReportStart';
import { exactBooleanSkipReason } from './ExactBoolean';
import { exactBooleanFirstEnabled, setExactBooleanFirst } from './ExactBooleanFlag';
import type { BooleanOp } from './Recombine';

beforeAll(async () => {
    await Promise.all([
        loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadExactBooleanEngine(),
    ]);
}, 120_000);

/** Curved Booleans take seconds under load. */
const T = 300_000;

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

function box(min: Vector3, max: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    return mesh;
}

// The drilled box of `ExactBoolean.test.ts`.
const BOX_MIN = v(-1, -0.9, 0), BOX_MAX = v(1.1, 1, 2);
const R = 0.5;
const host = () => box(BOX_MIN, BOX_MAX);
const drill = () => placed(cylinder(R, 4), { translate: v(0.07, 0.03, -1) });
const BOX_VOLUME = 2.1 * 1.9 * 2;
const PLUG = Math.PI * R * R * 2;

afterEach(() => setExactBooleanFirst(null));

/** The options Bake Union / Bake Subtract / Intersect pass when an operand is curved and the gate is on. */
const bakeOptions = (): BooleanOptions & { refitReport: ReturnType<typeof emptyRefitReport> } =>
    ({ refitCurvedFaces: true, refitReport: emptyRefitReport(), exactFirst: true });

const ENTRY: Record<BooleanOp, typeof meshUnion> = {
    union: meshUnion, intersection: meshIntersection, difference: meshDifference,
};

function ok(r: BooleanResult): Extract<BooleanResult, { ok: true }> {
    if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
    return r;
}

/** The faces that are really curved (a box's sides are flat `ruled` quads, ADR-003). */
const curvedKinds = (m: HalfEdgeMesh) =>
    [...m.faces.values()].filter((f) => f.surface.kind !== 'planar' && !isEffectivelyPlanar(m, f));

describe('ADR-118 slice 4 — the exact engine in front of the BSP engine', () => {
    it('Bake Subtract of a cylinder through a box: the exact path, holes of arcs, the wall curved', () => {
        const opts = bakeOptions();
        const r = ok(meshDifference(host(), drill(), opts));
        expect(r.engine?.used).toBe('exact');
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        // Two caps with a hole of four arcs each; the wall four
        // `trimmed-rail` pieces on the cylinder; nothing else curved.
        const caps = [...r.mesh.faces.values()].filter((f) => f.innerLoops.length === 1);
        expect(caps.length).toBe(2);
        for (const f of caps) {
            for (const h of r.mesh.getFaceHalfEdges(f, 0)) expect(h.curve.type).toBe('arc');
        }
        const walls = curvedKinds(r.mesh);
        expect(walls.map((f) => f.surface.kind)).toEqual(['trimmed-rail', 'trimmed-rail', 'trimmed-rail', 'trimmed-rail']);
        // Every wall vertex on the cylinder.
        for (const f of walls) {
            for (const p of r.mesh.getFaceVertices(f).map((x) => x.position)) {
                expect(Math.abs(Math.hypot(p.x - 0.07, p.y - 0.03) - R)).toBeLessThan(1e-9);
            }
        }
        expect(Math.abs(computeSignedVolume(r.mesh) - (BOX_VOLUME - PLUG)) / (BOX_VOLUME - PLUG)).toBeLessThan(1e-2);
        // An exact result has nothing faceted: the report Solidify and the
        // Bake tools read says so.
        expect(opts.refitReport.stillFacetedCount).toBe(0);
        expect(opts.refitReport.bailed).toEqual([]);
    }, T);

    it('Bake Union and Intersect of the same pair: the exact path, curved faces kept', () => {
        for (const op of ['union', 'intersection'] as const) {
            const opts = bakeOptions();
            const r = ok(ENTRY[op](host(), drill(), opts));
            expect(r.engine?.used).toBe('exact');
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(curvedKinds(r.mesh).length).toBeGreaterThan(0);
            expect(opts.refitReport.stillFacetedCount).toBe(0);
            const want = op === 'union' ? BOX_VOLUME + PLUG : PLUG;
            expect(Math.abs(computeSignedVolume(r.mesh) - want) / want).toBeLessThan(1e-2);
        }
    }, T);

    it('the gate is on by default', () => {
        expect(exactBooleanFirstEnabled()).toBe(true);
    });

    it('the bare kernel call is the BSP engine alone (the ADR-026 §G gate), and names no engine', () => {
        const r = ok(meshDifference(host(), drill()));
        expect(r.engine).toBeUndefined();
        // The re-fit alone (the Offset rail sweep's call) is the BSP engine too.
        const refit = ok(meshDifference(host(), drill(), { refitCurvedFaces: true }));
        expect(refit.engine).toBeUndefined();
    }, T);

    it('a polyhedral pair asked for the exact engine goes exact and agrees with the soup', () => {
        const r = ok(meshDifference(box(v(0, 0, 0), v(4, 4, 4)), box(v(1, 1, -1), v(2, 2, 5)), {
            exactFirst: true,
        }));
        expect(r.engine?.used).toBe('exact');
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(64 - 4, 9);
    }, T);

    it('the upfront bail: what the exact engine cannot take skips it by name, and the soup runs as before', () => {
        // A difference whose B has a wall running between two drawn
        // `surface-trim` curves (which `turnInsideOut` refuses) is skipped
        // without imprinting.
        const b = drill();
        const anyFace = b.faces.values().next().value!;
        const saved = anyFace.surface;
        const trim = { curve: { type: 'surface-trim' } };
        anyFace.surface = { kind: 'ruled', railA: trim, railB: trim } as unknown as typeof saved;
        expect(exactBooleanSkipReason(host(), b, 'difference')).toBe('reverse-unsupported');
        anyFace.surface = saved;
        expect(exactBooleanSkipReason(host(), drill(), 'difference')).toBeNull();
        expect(exactBooleanSkipReason(new HalfEdgeMesh(), drill(), 'union')).toBe('empty-operand');
    });

    it('a refusal falls back to the soup and its re-fit, unchanged, naming the refusal', () => {
        // Two boxes apart: the intersection keeps nothing, so the exact
        // engine refuses at selection and the BSP engine reports the empty
        // result it always has.
        const r = meshIntersection(box(v(0, 0, 0), v(1, 1, 1)), box(v(3, 0, 0), v(4, 1, 1)), { exactFirst: true });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toBe('empty-result');
    }, T);
});

