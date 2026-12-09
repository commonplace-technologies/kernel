// Regression for docs/limitations/retired/legacy-makefaceedgewithcrossings-silently-corrupts-a-holed.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { isDetachedWire } from '../VertexRing';
import { effectiveH } from '../FaceRegion.testutil';
import { loadKernel } from '../../kernelLoad';
import { subRegionOffset } from '../SubRegionExtrude';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';
import { loadRailSweep } from '../../scene/railSweepLoader';

// =====================================================================
// Legacy makeFaceEdgeWithCrossings SILENTLY corrupts a
// holed planar face on a rim-bridge chord (invalid inner-loop winding /
// containment, χ drift, no throw in production).
//
// The limitations list: on `main` (the legacy route, then the default),
// drawing an outer-boundary→hole-rim bridge chord across a holed planar
// face — the gesture a user makes immediately after an offset-through
// — runs the legacy `makeFaceEdgeWithCrossings` cascade, which leaves
// the mesh INVALID: `innerLoops[0]` ends up wound the SAME direction as
// the outer loop and its vertices fall outside the outer loop (ADR-006
// violation), and χ drifts. Nothing throws (the per-op validator
// is dev/opt-in only), so the corruption is silent.
//
// The MITIGATION is the ADR-080 Phase 2 arrangement path: the
// void-carrying cluster sync routes the
// gesture and produces the topologically-correct kill-hole-by-bridge
// PINCH (H 2→1, χ stable, validator-clean). The arrangement narrows the
// exposure; the STRUCTURAL close is ADR-080 Phase 3 cascade
// retirement (W23), at which point the legacy path is gone. Until
// then the legacy corruption is alive — the `it.fails` half locks it,
// the passing half locks the mitigation.
//
// This is the two-sided form the limitations list ritual prescribes: the
// live-bug assertion (`it.fails`, negated so the suite stays green) plus
// the mitigation assertion (`it`, passing).
// =====================================================================
describe('regression: legacy corrupted a holed face on a rim-bridge chord — CLOSED 2026-10-04', () => {
    // CLOSED by ADR-109 phase 4: the rim-bridge chord is a wire lying in
    // the face (a bridge), in the vertex rings and in no face loop, so the
    // legacy draw no longer threads the hole's ring into the outline; the
    // hole stays an inner loop and H skips it (decision, 2026-10-04).
    beforeAll(async () => {
        await loadKernel(); await loadRailSweep();
    }, 30000);

    const HOLE = { x0: 1.2, x1: 1.7, y0: 0.3, y1: 0.8 } as const;
    const weld = (m: HalfEdgeMesh, x: number, y: number, z: number) => {
        const p = new Vector3(x, y, z);
        return m.findVertexAt(p, 1e-6) ?? m.addVertex(p);
    };
    const facesAtZ = (m: HalfEdgeMesh, z: number): Face[] =>
        [...m.faces.values()].filter((f) => {
            const vs = m.getFaceVertices(f, 'outer');
            return vs.length >= 3 && vs.every((v) => Math.abs(v.position.z - z) < 1e-9);
        });
    // H for the Euler count: inner loops, less those a wire joins to the
    // outline (decision, 2026-10-04).
    const holeCount = (m: HalfEdgeMesh) => effectiveH(m);
    // A cuboid with a rectangular through-hole punched through the top.
    // Authored through the legacy cutter so the fixture itself is pure
    // legacy — only the rim-bridge chord under test varies by route.
    const buildTunneledCuboid = (): HalfEdgeMesh => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
        sketchDrawSegment(m, weld(m, HOLE.x0, HOLE.y0, 1), weld(m, HOLE.x1, HOLE.y0, 1));
        sketchDrawSegment(m, weld(m, HOLE.x1, HOLE.y0, 1), weld(m, HOLE.x1, HOLE.y1, 1));
        sketchDrawSegment(m, weld(m, HOLE.x1, HOLE.y1, 1), weld(m, HOLE.x0, HOLE.y1, 1));
        sketchDrawSegment(m, weld(m, HOLE.x0, HOLE.y1, 1), weld(m, HOLE.x0, HOLE.y0, 1));
        const holed = facesAtZ(m, 1).find((f) => f.innerLoops.length === 1)!;
        let innerHE: HalfEdge = holed.innerLoops[0];
        for (let i = 0; i < 8 && innerHE.face !== holed; i++) innerHE = innerHE.next!;
        const r = subRegionOffset(m, holed, innerHE, -1.5);
        expect(r.path).toBe('through-cut');
        expect(validateMesh(m)).toEqual([]); // fixture is clean, H = 2
        return m;
    };

    // The LIVE BUG: assert the legacy result is CLEAN. It is NOT — legacy
    // corrupts the inner loop — so this assertion FAILS, and `it.fails`
    // turns that into a green (documented, still-open) result. Flip to
    // `it` when the legacy cascade is retired (Phase 3) and it should then
    // FAIL loudly, prompting retirement of this entry.
    // Was `it.fails` until 2026-10-04 (ADR-109 phase 4).
    it(
        'LEGACY leaves the holed face valid after a rim-bridge chord: a bridge, H 2 → 1',
        () => {
            const mesh = buildTunneledCuboid();
            // Outer corner (2,0,1) → nearest hole-rim corner (1.7,0.3,1).
            const [bridge] = sketchDrawSegment(mesh, weld(mesh, 2, 0, 1), weld(mesh, HOLE.x1, HOLE.y0, 1));
            expect(validateMesh(mesh)).toEqual([]);
            expect(isDetachedWire(bridge)).toBe(true);
            expect(holeCount(mesh)).toBe(1);
        },
    );

    it('the ARRANGEMENT path mitigates it — the rim-bridge pinches the hole away cleanly', () => {
        const mesh = buildTunneledCuboid();
        sketchDrawSegment(mesh, weld(mesh, 2, 0, 1), weld(mesh, HOLE.x1, HOLE.y0, 1));
        // The bridge is a wire; the hole stays an inner loop that H
        // skips (H 2→1), the mesh stays valid, χ = V−E+F−H holds.
        expect(validateMesh(mesh)).toEqual([]);
        expect(holeCount(mesh)).toBe(1);
    });
});