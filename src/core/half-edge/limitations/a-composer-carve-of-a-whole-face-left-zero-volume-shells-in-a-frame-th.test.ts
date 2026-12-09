// Regression for docs/limitations/retired/a-composer-carve-of-a-whole-face-left-zero-volume-shells-in-a-frame-th.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from '../MeshValidator';
import { loadKernel } from '../../kernelLoad';
import { carveSubRegionThroughHost } from '../SubRegionExtrude';
import { offsetFaceNormal } from '../OffsetPlan';
import { FRAMES, U_FOOTPRINT, buildPrism, type Frame } from '../ConcavePrismFixtures.testutil';
import { buildWindowedBox, counts, inFrame } from '../InscribedThroughCut.testutil';
import { loadRailSweep } from '../../scene/railSweepLoader';

// ---------------------------------------------------------------------------
// A composer cutter whose WALLS lie in the solid's own walls, off-axis —
// CLOSED 2026-10-02
// ---------------------------------------------------------------------------
// The limitations list: "A composer carve of a WHOLE face left zero-volume
// shells in a frame that is not axis-aligned".
describe('regression: a composer carve of a whole face left zero-volume shells off-axis — CLOSED 2026-10-02', () => {
    beforeAll(async () => {
        await loadKernel(); await loadRailSweep();
    }, 30000);

    /** The U's left prong cut off: its slot-side face pushed 1.3 through the 1-thick prong. */
    function prongCutOff(frame: Frame): HalfEdgeMesh {
        const mesh = buildPrism(U_FOOTPRINT, frame);
        const plusX = new Vector3(1, 0, 0).transformDirection(frame.matrix);
        const at = inFrame(frame, 1, 2, 0.5);
        const slotSide = [...mesh.faces.values()].find((f) => {
            if (offsetFaceNormal(mesh, f).dot(plusX) < 0.999) return false;
            const vs = mesh.getFaceVertices(f, 'outer');
            const c = vs.reduce((a, v) => a.add(v.position), new Vector3()).divideScalar(vs.length);
            return c.distanceTo(at) < 1e-6 * frame.scale;
        });
        if (!slotSide) throw new Error('fixture: no slot-side face');
        const corners = mesh.getFaceVertices(slotSide, 'outer').map((v) => v.position.clone());
        // What the Offset tool's planar `through-cut` builds for a whole
        // face: the face's own outline, swept inward.
        expect(carveSubRegionThroughHost(mesh, corners, -1.3 * frame.scale)).toBe(true);
        return mesh;
    }

    /** A 0.4 pocket over the whole of a holed cap (the tool's `composer-carve`). */
    function capLowered(frame: Frame): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        const { cap } = buildWindowedBox(mesh, frame);
        const corners = mesh.getFaceVertices(cap, 'outer').map((v) => v.position.clone());
        expect(carveSubRegionThroughHost(mesh, corners, -0.4 * frame.scale)).toBe(true);
        return mesh;
    }

    const L_PRISM = 'V12 E18 F8 H0 C1 G0';
    const BOX = 'V8 E12 F6 H0 C1 G0';

    it('control: axis-aligned, both carves are exact', () => {
        expect(counts(prongCutOff(FRAMES[0]))).toBe(L_PRISM);
        expect(counts(capLowered(FRAMES[0]))).toBe(BOX);
    });

    for (const frame of FRAMES.slice(1)) {
        // Before: C = 2 to 4 here, validator-clean and with the right
        // volume. The cutter's walls lie in the solid's walls; rounded to
        // float32 in the model's frame the two came apart. The carve is
        // now composed in the cutter's own frame.
        it(`${frame.name}: the prong is cut off as one L prism`, () => {
            const prong = prongCutOff(frame);
            expect(counts(prong)).toBe(L_PRISM);
            expect(validateMesh(prong, '+1', { expectClosed: true })).toEqual([]);
            expect(Math.abs(computeSignedVolume(prong) / (5 * frame.scale ** 3) - 1)).toBeLessThan(1e-6);
        });
        it(`${frame.name}: the holed cap is lowered to one box`, () => {
            const lowered = capLowered(frame);
            expect(counts(lowered)).toBe(BOX);
            expect(validateMesh(lowered, '+1', { expectClosed: true })).toEqual([]);
            expect(Math.abs(computeSignedVolume(lowered) / (5.4 * frame.scale ** 3) - 1)).toBeLessThan(1e-6);
        });
    }
});