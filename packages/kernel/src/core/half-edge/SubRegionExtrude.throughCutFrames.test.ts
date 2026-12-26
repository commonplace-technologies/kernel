/**
 * ADR-026 Phase 2(b) — the through-cut of a window drawn on a flat wall,
 * in three frames.
 *
 * Two defects, both `validateMesh`-clean, both on a plain box:
 *
 *  1. Pushed EXACTLY the wall's depth in an axis-aligned frame, the carve
 *     prism ended on the far wall and the composer left that wall in
 *     place: a pocket with a zero-thickness floor (F 11, H 1, G 0), not a
 *     tunnel.
 *  2. In a frame that is not axis-aligned, at any depth, the window's
 *     pane was left behind as a zero-volume second shell (V 20, F 12,
 *     C 2): the cutter's near face lay in the cap's plane and float32
 *     rounding separated them.
 *
 * `subRegionOffset` now heals the window out of its wall and places the
 * cutter's two caps in open air (`healInscribedFace`,
 * `OffsetPlan.cutterSpanInAir`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { EXACT_PICK_STATS } from './ExactFacePick';
import { validateMesh, computeSignedVolume } from './MeshValidator';
import { loadRailSweep } from '../scene/railSweepLoader';
import { healInscribedFace, subRegionOffset } from './SubRegionExtrude';
import { cutterDepthInAir, cutterSpanInAir, offsetFaceNormal } from './OffsetPlan';
import { FRAMES, U_FOOTPRINT, buildPrism } from './ConcavePrismFixtures.testutil';
import {
    TUNNELED_BOX,
    buildWindowedBox,
    counts,
    heightRange,
    inFrame,
    tunneledVolume,
} from './InscribedThroughCut.testutil';

beforeAll(async () => {
    await loadRailSweep(); // the kernel's Boolean composes a committed push
}, 30000);

describe('subRegionOffset — a window pushed through a flat wall is one clean tunnel', () => {
    for (const frame of FRAMES) {
        for (const [depth, what] of [
            [1, 'exactly the wall depth'],
            [1.2, 'past the far wall'],
            [1.5, 'well past the far wall'],
        ] as const) {
            it(`${frame.name}: pushed ${what} (${depth})`, () => {
                const mesh = new HalfEdgeMesh();
                const { cap, inner } = buildWindowedBox(mesh, frame);
                const result = subRegionOffset(mesh, cap, inner, -depth * frame.scale);
                expect(result.path).toBe('through-cut');
                if (result.path === 'through-cut') expect(result.carved).toBe(true);
                expect(result.wallDepth / frame.scale).toBeCloseTo(1, 9);

                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                // One shell, one tunnel, and nothing else: no floor left
                // on the far wall (F 11, H 1, G 0), no pane left behind as
                // a second shell (V 20, F 12, C 2).
                expect(counts(mesh)).toBe(TUNNELED_BOX);
                const exact = tunneledVolume(frame);
                expect(Math.abs(computeSignedVolume(mesh) - exact) / exact).toBeLessThan(1e-6);
                // The cutter starts above the cap and ends below the
                // bottom; neither end shows in the result.
                const [lo, hi] = heightRange(mesh, frame);
                expect(lo).toBeCloseTo(0, 5);
                expect(hi).toBeCloseTo(1, 5);
            });
        }
    }
});

describe('healInscribedFace — a drawn window taken back out of its wall', () => {
    for (const frame of FRAMES) {
        it(`${frame.name}: the box is the plain box again`, () => {
            const mesh = new HalfEdgeMesh();
            const { pane } = buildWindowedBox(mesh, frame);
            expect(counts(mesh)).toBe('V12 E16 F7 H1 C1 G0');
            expect(healInscribedFace(mesh, pane)).toBe(true);
            expect(counts(mesh)).toBe('V8 E12 F6 H0 C1 G0');
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        });
    }

    it('declines a face that is not inscribed, and leaves the mesh alone', () => {
        const mesh = new HalfEdgeMesh();
        const { cap } = buildWindowedBox(mesh, FRAMES[0]);
        const before = JSON.stringify(mesh.toJSON());
        expect(healInscribedFace(mesh, cap)).toBe(false);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('declines a window with other geometry attached to a corner', () => {
        const mesh = new HalfEdgeMesh();
        const frame = FRAMES[0];
        const { pane } = buildWindowedBox(mesh, frame);
        // A wire from the window's corner out across the cap.
        const corner = [...mesh.vertices.values()].find((v) => v.position.distanceTo(inFrame(frame, 1.8, 0.7, 1)) < 1e-9)!;
        mesh.makeEdgeVertex(corner, inFrame(frame, 2.4, 1.5, 1));
        const before = JSON.stringify(mesh.toJSON());
        expect(healInscribedFace(mesh, pane)).toBe(false);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});

describe('cutterSpanInAir — both cutter caps are placed in open air', () => {
    for (const frame of FRAMES) {
        it(`${frame.name}: the near cap is lifted; a far cap on the far wall goes past it; any other stays put`, () => {
            const mesh = new HalfEdgeMesh();
            const { pane } = buildWindowedBox(mesh, frame);
            const n = offsetFaceNormal(mesh, pane);
            const s = frame.scale;

            const exact = cutterSpanInAir(mesh, pane, n, -1 * s);
            expect(exact.lift).toBeGreaterThan(0);
            expect(exact.lift).toBeLessThan(0.1 * s);
            expect(exact.depth).toBeGreaterThan(1 * s);
            expect(exact.depth).toBeLessThan(1.1 * s);

            // A pocket's floor (inside the material) and a cap already in
            // the air behind the wall are where they were asked to be.
            expect(cutterSpanInAir(mesh, pane, n, -0.4 * s).depth).toBe(0.4 * s);
            expect(cutterSpanInAir(mesh, pane, n, -1.2 * s).depth).toBe(1.2 * s);
            // The far cap asked for alone is the same one.
            for (const d of [-0.4, -1, -1.2]) expect(cutterDepthInAir(mesh, pane, n, d * s)).toBe(cutterSpanInAir(mesh, pane, n, d * s).depth);
        });

        /** The face of `mesh` whose outward normal is `dir` (in the footprint's frame) nearest the footprint point (x, y). */
        const faceFacing = (mesh: HalfEdgeMesh, dir: Vector3, x: number, y: number): Face => {
            const along = dir.clone().transformDirection(frame.matrix);
            const at = inFrame(frame, x, y, 0.5);
            let best: Face | null = null;
            let bestDistance = Infinity;
            for (const f of mesh.faces.values()) {
                if (offsetFaceNormal(mesh, f).dot(along) < 0.999) continue;
                const vs = mesh.getFaceVertices(f, 'outer');
                const c = vs.reduce((a, v) => a.add(v.position), new Vector3()).divideScalar(vs.length);
                if (c.distanceTo(at) < bestDistance) [bestDistance, best] = [c.distanceTo(at), f];
            }
            return best!;
        };

        it(`${frame.name}: a cap that would only touch the next wall across a gap stops short of it, half-way at most`, () => {
            // A hook: a spine x ∈ [0, 1], a lower arm y ∈ [0, 1] and an
            // upper arm y ∈ [2, 3] out to x = 3, the spine standing on to
            // y = 4. The upper arm's top (x ∈ [1, 3], normal +y) pushed 2
            // crosses the arm and the slot and lands, under its whole
            // footprint, on the lower arm's top across the slot.
            const mesh = buildPrism([[0, 0], [3, 0], [3, 1], [1, 1], [1, 2], [3, 2], [3, 3], [1, 3], [1, 4], [0, 4]], frame);
            const s = frame.scale;
            const armTop = faceFacing(mesh, new Vector3(0, 1, 0), 2, 3);
            const across = cutterSpanInAir(mesh, armTop, offsetFaceNormal(mesh, armTop), -2 * s);
            // Back into the slot (y ∈ (1, 2)), no further than its middle.
            expect(across.depth).toBeLessThan(2 * s);
            expect(across.depth).toBeGreaterThanOrEqual(1.5 * s - 1e-9 * s);
            expect(across.lift).toBeGreaterThan(0);
        });

        it(`${frame.name}: a cap that ends in material under part of its footprint stays where it was asked`, () => {
            // The U: prongs x ∈ [0, 1] and [2, 3] over a base y ∈ [0, 1].
            // The left prong's slot-side face (normal +x) pushed 1 comes
            // out of the prong's outer wall. The right prong's outer face
            // (x = 3, y ∈ [0, 3], normal +x) pushed 2 lands on the left
            // prong's slot-side face over the slot, but in the base below
            // it: backed off, the cut would leave a slab of the base.
            const mesh = buildPrism(U_FOOTPRINT, frame);
            const s = frame.scale;
            const plusX = new Vector3(1, 0, 0);
            const slotSide = faceFacing(mesh, plusX, 1, 2);
            const out = cutterSpanInAir(mesh, slotSide, offsetFaceNormal(mesh, slotSide), -1 * s);
            expect(out.depth).toBeGreaterThan(1 * s);
            // In front of the slot-side face the other prong is one slot
            // away: the lift stays inside the near half of the slot.
            expect(out.lift).toBeLessThanOrEqual(0.5 * s + 1e-9 * s);

            const outer = faceFacing(mesh, plusX, 3, 1.5);
            const across = cutterSpanInAir(mesh, outer, offsetFaceNormal(mesh, outer), -2 * s);
            expect(across.depth).toBe(2 * s);
            // In front of the outer face there is nothing: a full margin.
            expect(across.lift).toBeGreaterThan(0);
        });
    }
});

describe('cutterDepthInAir: a ray that settles the cap is the last one cast', () => {
    it('casts one ray at the curved underside of a bar, not one per sample', () => {
        // ABC 00069097: 70 rays at a thread's freeform faces took minutes, where the first said the cap stays.
        const mesh = new HalfEdgeMesh();
        const at = (x: number, z: number) => new Vector3(x, 0, z);
        const a = mesh.addVertex(at(-2, 3));
        const { vertex: b } = mesh.makeEdgeVertex(a, at(-2, 1));
        const c = mesh.addVertex(at(2, 1));
        mesh.makeBezierEdge(b, c, { type: 'bezier-cubic', controls: [at(-2, 1), at(-1, 0), at(1, 0), at(2, 1)] });
        const { vertex: d } = mesh.makeEdgeVertex(c, at(2, 3));
        mesh.makeFaceEdge(d, a);
        const section = [...mesh.faces.values()][0];
        const base = section.outerLoop!.twin!;
        mesh.extrudeFace(section, 5);
        closeBottomFromNullFaceLoop(mesh, base);
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 3))!;
        const before = EXACT_PICK_STATS.calls;
        expect(cutterDepthInAir(mesh, top, new Vector3(0, 0, 1), -2.5)).toBe(2.5);
        expect(EXACT_PICK_STATS.calls - before).toBe(1);
    });
});
