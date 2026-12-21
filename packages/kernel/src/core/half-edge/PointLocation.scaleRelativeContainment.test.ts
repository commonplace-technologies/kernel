/**
 * ADR-083 Phase 1 (Family 1 + the Family-5 sibling) — scale-relative
 * containment tolerances in `PointLocation`, and the routed
 * `computePathNormal` degeneracy floor that was the actual sub-watch
 * authoring blocker.
 *
 * THE REPRODUCTION THIS FILE EXISTS TO PIN. An earlier change routed `detectFace`'s
 * degenerate-AREA gate and unblocked exact-topology authoring at 2e-3 and 1e-3. It then
 * found authoring still broke at 5e-4 and hypothesized `PointLocation`'s
 * absolute containment tolerances (`planarTolerance = 1e-6`, `CHORD_DEV`) as the
 * cause, reached via the ADR-006 H2 hole-routing path. Bisecting the break
 * REFUTED that hypothesis. The real blocker was a SECOND absolute `|Newell|²`
 * floor — `HalfEdgeMesh.computePathNormal`'s `1e-12` — i.e. another Family-5
 * degenerate-measure gate, not a Family-1 containment band:
 *
 *   `computePathNormal` returns the Newell vector UN-normalized when
 *   `|N|² < 1e-12` (below loop area 5e-7 model-units²). `detectFace`'s
 *   outer-boundary rejection then computes
 *   `newFaceNormal.dot(computePathNormal(neighborVertices)) < -0.1`. Handed a
 *   ~1e-7-magnitude vector instead of a unit one, the dot collapses to ~1e-7,
 *   the anti-parallel test silently misses, and `makeFaceEdge`'s companion
 *   `detectFace` call mints a SECOND face on the BACK of the just-closed base
 *   loop. `addCuboidShell.detachH2HoleIfRouted` then finds
 *   `baseOuterTwin.face !== null` but absent from that face's `innerLoops` and
 *   throws the "left the topology in an inconsistent state" error.
 *
 * So the failure SURFACES in the H2 hole-routing path (which is why it looked
 * like containment) but does not ORIGINATE there. The `1.2·S × 0.8·S` generator
 * rectangle crosses the `1e-12` floor at S ≈ 7.2e-4, matching the empirical
 * cliff exactly (1e-3 authored; 7e-4 did not).
 *
 * The Family-1 containment routing in this file is therefore justified on
 * DIMENSIONAL grounds rather than as the blocker fix — see
 * `CHORD_DEV_REL`'s note for why the
 * chord budget does NOT derive from the render deviation.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addCuboidShell } from './CuboidBuilder';
import {
    DETECT_FACE_AREA_CALIBRATION,
    PATH_NORMAL_AREA_CALIBRATION,
    LEGACY_PATH_NORMAL_AREA_SQ,
    LEGACY_DEGENERATE_AREA_SQ,
    degenerateLoopAreaFloorSq,
} from './FaceDetection';
import {
    CHORD_DEV_REL,
    RESIDUAL_REL,
    containmentChordDeviation,
    residualBandSq,
} from '../math/ScaleRelativeTolerance';
import { legacyChordDeviation } from './PointLocation';

/** `V/E/F/H` signature. */
function sig(m: HalfEdgeMesh): string {
    let H = 0;
    for (const f of m.faces.values()) H += f.innerLoops.length;
    return `${m.vertices.size}/${m.halfEdges.size / 2}/${m.faces.size}/${H}`;
}
function chi(m: HalfEdgeMesh): number {
    let H = 0;
    for (const f of m.faces.values()) H += f.innerLoops.length;
    return m.vertices.size - m.halfEdges.size / 2 + m.faces.size - H;
}
/** The corpus generator's cuboid at geometry scale `S`. */
function watchBox(S: number): { min: Vector3; max: Vector3 } {
    return { min: new Vector3(0, 0, 0), max: new Vector3(1.2 * S, 0.8 * S, 0.6 * S) };
}

// ---------------------------------------------------------------------------
// 1. The reproduction, as a behavioral pin
// ---------------------------------------------------------------------------

describe('ADR-083 — sub-watch authoring (the 5e-4 blocker)', () => {
    it('authors a clean shell at 5e-4 (was: throw from a spurious second face)', () => {
        const mesh = new HalfEdgeMesh();
        expect(() => addCuboidShell(mesh, watchBox(5e-4))).not.toThrow();
        expect(sig(mesh)).toBe('8/12/6/0');
        expect(chi(mesh)).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('the base-loop closure mints exactly ONE face at 5e-4 — the direct mechanism', () => {
        // Pre-fix this closure produced TWO faces (the back-side loop escaped
        // `detectFace`'s outer-boundary rejection because `computePathNormal`
        // handed it an un-normalized neighbor normal). This is the tightest
        // possible statement of the bug: one closed planar loop, one face.
        const S = 5e-4;
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(1.2 * S, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1.2 * S, 0.8 * S, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 0.8 * S, 0));
        const closing = mesh.makeFaceEdge(v3, v0);

        expect(mesh.faces.size).toBe(1);
        const baseFace = closing.face;
        expect(baseFace).not.toBeNull();
        // The back side of the loop must remain BOUNDARY (face === null) — that
        // is what `addCuboidShell` relies on for its bottom backfill.
        expect(baseFace!.outerLoop!.twin!.face).toBeNull();
    });

    it('authors cleanly across the whole newly-reached band (5e-4 … 1e-8)', () => {
        for (const S of [5e-4, 1e-4, 1e-5, 1e-6, 1e-7, 1e-8]) {
            const mesh = new HalfEdgeMesh();
            expect(() => addCuboidShell(mesh, watchBox(S)), `S=${S}`).not.toThrow();
            expect(sig(mesh), `S=${S}`).toBe('8/12/6/0');
            expect(validateMesh(mesh), `S=${S}`).toEqual([]);
        }
    });

    it('computePathNormal returns a UNIT normal at sub-watch extent', () => {
        const S = 5e-4;
        const mesh = new HalfEdgeMesh();
        const verts = [
            mesh.addVertex(new Vector3(0, 0, 0)),
            mesh.addVertex(new Vector3(1.2 * S, 0, 0)),
            mesh.addVertex(new Vector3(1.2 * S, 0.8 * S, 0)),
            mesh.addVertex(new Vector3(0, 0.8 * S, 0)),
        ];
        // |N|² = (2·A)² = (2 · 1.2·0.8·S²)² ≈ 2.3e-13 — under the old absolute
        // 1e-12, which handed it back un-normalized (the bug).
        const routed = mesh.computePathNormal(verts);
        expect(routed.length()).toBeCloseTo(1, 12); // unit: the fix
        // And the anti-parallel test `detectFace` runs now actually works.
        expect(routed.dot(new Vector3(0, 0, -1))).toBeLessThan(-0.1);
    });
});

// ---------------------------------------------------------------------------
// 2. Calibration: unit-extent parity is the ADR's promise
// ---------------------------------------------------------------------------

describe('ADR-083 — Family-1 / Family-5 calibration invariants', () => {
    it('every degenerate-area calibration satisfies (rel · 1²)² === its historical absolute', () => {
        for (const [c, legacy] of [
            [DETECT_FACE_AREA_CALIBRATION, LEGACY_DEGENERATE_AREA_SQ],
            [PATH_NORMAL_AREA_CALIBRATION, LEGACY_PATH_NORMAL_AREA_SQ],
        ] as const) {
            // Relative comparison — `1e-5 * 1e-5` is 1.0000000000000002e-10 in
            // binary floating point, so an absolute-digits check is the wrong
            // instrument for a constant this small.
            expect(Math.abs(c.rel * c.rel - legacy) / legacy).toBeLessThan(1e-12);
        }
        // The two sites keep DISTINCT calibrations on purpose — collapsing
        // computePathNormal onto AREA_REL would make it 100× stricter at unit
        // extent and break the corpus's unit-scale gate.
        expect(LEGACY_PATH_NORMAL_AREA_SQ).toBe(1e-12);
        expect(PATH_NORMAL_AREA_CALIBRATION.rel).not.toBe(DETECT_FACE_AREA_CALIBRATION.rel);
    });

    it('the routed path-normal floor reproduces 1e-12 at unit loop extent', () => {
        // A unit-diagonal loop: AABB diagonal exactly 1.
        const pts = [new Vector3(0, 0, 0), new Vector3(1, 0, 0)];
        expect(degenerateLoopAreaFloorSq(pts, PATH_NORMAL_AREA_CALIBRATION)).toBeCloseTo(1e-12, 40);
    });

    it('a zero-extent operand yields +Infinity (legacy “0 < eps” verdict preserved)', () => {
        const coincident = [new Vector3(2, 2, 2), new Vector3(2, 2, 2)];
        expect(degenerateLoopAreaFloorSq(coincident, PATH_NORMAL_AREA_CALIBRATION)).toBe(
            Number.POSITIVE_INFINITY,
        );
    });

    it('chord-deviation and residual constants reproduce their legacy values at unit extent', () => {
        // CHORD_DEV: legacy was `max(planarTolerance · 0.1, 1e-5)`, pinned at the
        // 1e-5 floor for every default caller (planarTolerance = 1e-6 ⇒ 1e-7).
        expect(legacyChordDeviation(1e-6)).toBe(1e-5);
        expect(containmentChordDeviation(1)).toBeCloseTo(1e-5, 20);
        expect(CHORD_DEV_REL).toBe(1e-5);
        // RESIDUAL: the gated quantity is SQUARED, so the band is squared —
        // (1e-6 · 1)² = 1e-12, matching the legacy `tolerance · tolerance`.
        expect(residualBandSq(1)).toBeCloseTo(1e-6 * 1e-6, 24);
        expect(RESIDUAL_REL).toBe(1e-6);
    });

    it('both containment derivers are LINEAR in scale ([L]), unlike the [L⁴] area floor', () => {
        // Dimensional honesty (ADR-083 D1) made checkable: a 10× operand gives
        // 10× the chord budget and 10² the SQUARED residual band, whereas the
        // area floor — gated against |Newell|² — grows 10⁴.
        expect(containmentChordDeviation(10) / containmentChordDeviation(1)).toBeCloseTo(10, 9);
        expect(residualBandSq(10) / residualBandSq(1)).toBeCloseTo(100, 9);
        const unit = [new Vector3(0, 0, 0), new Vector3(1, 0, 0)];
        const ten = [new Vector3(0, 0, 0), new Vector3(10, 0, 0)];
        const ratio =
            degenerateLoopAreaFloorSq(ten, PATH_NORMAL_AREA_CALIBRATION) /
            degenerateLoopAreaFloorSq(unit, PATH_NORMAL_AREA_CALIBRATION);
        expect(ratio).toBeCloseTo(1e4, 0);
    });
});

// ---------------------------------------------------------------------------
// 3. Containment verdict parity at unit extent + relative correctness at scale
// ---------------------------------------------------------------------------

/**
 * A single planar quad face of extent `S`, plus the in-plane / off-plane probe
 * points the containment predicate is asked about.
 */
function planarQuad(S: number): {
    mesh: HalfEdgeMesh;
    /** `null` when the scale is below the active degenerate-area floor. */
    face: import('./HalfEdgeMesh').Face | null;
} {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(S, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(S, S, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, S, 0));
    const closing = mesh.makeFaceEdge(v3, v0);
    return { mesh, face: closing.face };
}

describe('ADR-083 — containment verdict parity and scale behavior', () => {
    it('unit extent: interior / exterior / off-plane verdicts', () => {
        const probes: [Vector3, boolean][] = [
            [new Vector3(0.5, 0.5, 0), true],
            [new Vector3(0.01, 0.01, 0), true],
            [new Vector3(1.5, 0.5, 0), false],
            [new Vector3(-0.5, 0.5, 0), false],
            [new Vector3(0.5, 0.5, 0.5), false], // far off-plane
        ];
        const { mesh, face } = planarQuad(1);
        for (const [p, expected] of probes) {
            expect(mesh.pointInFaceTrimmed(p, face!), `${p.toArray()}`).toBe(expected);
        }
    });

    it('sub-watch extent: containment still resolves correctly', () => {
        // At 1e-4 extent the old absolute degenerate-area floor could not even
        // MINT the face.
        const S = 1e-4;
        const { mesh, face } = planarQuad(S);
        expect(face).not.toBeNull();
        // Interior, exterior, and a point half the face's extent off-plane —
        // the verdicts must track the OPERAND's geometry, not model units.
        expect(mesh.pointInFaceTrimmed(new Vector3(S / 2, S / 2, 0), face!)).toBe(true);
        expect(mesh.pointInFaceTrimmed(new Vector3(1.5 * S, S / 2, 0), face!)).toBe(false);
        expect(mesh.pointInFaceTrimmed(new Vector3(S / 2, S / 2, 0.5 * S), face!)).toBe(false);
    });

    it('the chord budget tracks the operand across 10 orders of extent', () => {
        // The property that matters for containment: the densification budget is
        // always the SAME FRACTION of the face, so the even-odd polygon
        // represents the loop equally well at every scale. Under the legacy
        // absolute 1e-5 this fraction ranged from 2e-2 (watch) to 1e-7 (site).
        for (const S of [1e-4, 1e-2, 1, 1e2, 1e4]) {
            expect(containmentChordDeviation(S) / S, `S=${S}`).toBeCloseTo(CHORD_DEV_REL, 12);
        }
        // …and it is 1/1000 of the planarity band at EVERY scale, which is the
        // relation the legacy site's own comment claimed but did not have (1e-5
        // was 10× LOOSER than the 1e-6 planarTolerance it sat under).
        expect(containmentChordDeviation(1) / (0.01 * 1)).toBeCloseTo(1e-3, 12);
    });

    it('does NOT adopt the old absolute render deviation: that would exceed the whole watch model', () => {
        // The sag-gate precedent was considered and rejected — see
        // CHORD_DEV_REL's note. This locks the arithmetic behind that rejection
        // so a future "just use the render contract" refactor trips here.
        const RENDER_DEVIATION = 0.005;
        const watchDiagonal = Math.hypot(1.2, 0.8, 0.6) * 2e-3; // ≈ 3.1e-3
        expect(RENDER_DEVIATION).toBeGreaterThan(watchDiagonal);
        expect(containmentChordDeviation(watchDiagonal)).toBeLessThan(watchDiagonal);
    });
});
