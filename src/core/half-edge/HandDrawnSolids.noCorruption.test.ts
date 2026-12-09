/**
 * No draw order corrupts the mesh (2026-11-25). Drawing a solid's edges in
 * any order may leave faces open, or have a line refused (a typed
 * `NonManifoldRejection`, the mesh untouched), but every step leaves a
 * mesh the validator passes.
 *
 * Two orders of a hand-drawn octahedron, reduced from a random sweep, used
 * to corrupt it:
 *  - a line from a wire's tip back to a twisted quad the wire hangs off
 *    split the quad into a `planar` face that was not flat
 *    (`chordLeavesTwistedRailFace`: it is drawn as a line now);
 *  - a line from the corner where two twisted quads meet threaded one
 *    quad's loop into the other's: the open-fan angle sort contradicted
 *    their sectors (`OpenFanChain.ts`: the sectors decide now).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { NonManifoldRejection } from './NonManifoldSanitizer';
import { kernelLine } from './KernelLine.testutil';
import { FRAMES, HIP_HOUSE, OCTAHEDRON, randomEdgeOrder, seeded, type Edge, type Frame, type Solid } from './HandDrawnSolids.testutil';

/** Draw `order` edge by edge; return the first step whose mesh the validator fails, with its errors. */
function firstCorruptStep(solid: Solid, order: readonly Edge[], frame: Frame): string | null {
    const mesh = new HalfEdgeMesh();
    const vs = solid.points.map((p) => mesh.addVertex(new Vector3(p[0], p[1], p[2]).applyMatrix4(frame.m)));
    for (const [a, b] of order) {
        try {
            kernelLine(mesh, vs[a], vs[b]);
        } catch (e) {
            if (!(e instanceof NonManifoldRejection)) throw e;
        }
        const errors = validateMesh(mesh);
        if (errors.length) return `${a}-${b}: ${errors[0]}`;
    }
    return null;
}

describe('hand-drawn solids: no draw order corrupts the mesh', () => {
    const reduced: Array<[string, Edge[]]> = [
        ['a line from a wire tip back to a twisted quad', [[2, 4], [2, 1], [0, 1], [4, 0], [4, 3], [3, 2]]],
        ['a wire from the corner where two twisted quads meet', [[0, 3], [4, 0], [4, 2], [3, 2], [2, 1], [0, 1], [0, 5]]],
    ];
    for (const [name, order] of reduced) {
        it(`octahedron, ${name}: validator-clean in every frame`, () => {
            for (const frame of FRAMES) expect(firstCorruptStep(OCTAHEDRON, order, frame), frame.name).toBeNull();
        });
    }

    it('hip-roofed box, a wire from a corner of two faces not in one plane: validator-clean in every frame', () => {
        const order: Edge[] = [[7, 6], [4, 8], [6, 5], [4, 7], [4, 5], [6, 8], [6, 2]];
        for (const frame of FRAMES) expect(firstCorruptStep(HIP_HOUSE, order, frame), frame.name).toBeNull();
    });

    for (const solid of [OCTAHEDRON, HIP_HOUSE]) {
        it(`${solid.name}: 60 random edge orders per frame, every step validator-clean`, () => {
            const corrupt: string[] = [];
            FRAMES.forEach((frame) => {
                const next = seeded(42);
                for (let k = 0; k < 60; k++) {
                    const step = firstCorruptStep(solid, randomEdgeOrder(solid, next), frame);
                    if (step) corrupt.push(`${frame.name} #${k} ${step}`);
                }
            });
            expect(corrupt).toEqual([]);
        }, 120_000);
    }
});
