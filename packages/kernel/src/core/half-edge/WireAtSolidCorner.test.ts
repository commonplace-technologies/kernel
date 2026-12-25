/**
 * Lines drawn from a tunnel's mouth go where they lie (ADR-080 corpus
 * seed 63971386).
 *
 * Two fan sorts gave up and left the order to the tangent-plane sort,
 * which projects every dart onto one plane and so threads a wire that
 * leaves that plane into the wrong face:
 *
 * - **A closed corner of a solid** (a corner of the mouth: the cap and two
 *   tunnel walls). A line from the mouth's corner along the cap went into
 *   a tunnel wall's loop. `sortNonCoplanarOpenFan` now takes closed fans
 *   too, and `placeWiresAtSolidCorner` places a wire on the closed-cycle
 *   path in the face whose plane it lies in.
 * - **A vertex in the middle of an open rim** (the mouth's rim once the
 *   cap is erased). Two lines through it, one either side of the wall's
 *   plane, could not be ordered across the straight gap, and both went
 *   into the wall. They are now ordered about the rim's line.
 *
 * Every rule passed the result except loop membership (rule 22): the
 * erase that followed left half-edges labeled with the wall on none of
 * its loops.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { isDetachedWire } from './VertexRing';
import { faceOfWire } from './FaceRegion.testutil';
import { addPolygonPrismShell } from './CuboidBuilder';
import { loadKernel } from '../kernelLoad';
import { loadRailSweep } from '../scene/railSweepLoader';
import { subRegionOffset } from './SubRegionExtrude';
import { FRAMES, type Frame } from './ConcavePrismFixtures.testutil';
import { TUNNELED_BOX, buildWindowedBox, counts, inFrame } from './InscribedThroughCut.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { eraseEdges, eraseEdgeByEdge } from '../controller/EraseController';
import { kernelLine } from './KernelLine.testutil';

beforeAll(async () => {
    await loadKernel();
    await loadRailSweep(); // the kernel's Boolean composes a committed push
    await loadCurveIntersectionSolver();
}, 30000);

const strict = (mesh: HalfEdgeMesh, closed = false) => validateMesh(mesh, closed ? '+1' : undefined, {
    expectClosed: closed, checkLoopMembership: true, checkFaceLiveness: true, checkRotationClosure: true,
});
/** The wire half-edges that lie in some face (ADR-109 phase 4: read off the rings). */
const labeled = (mesh: HalfEdgeMesh) => [...mesh.halfEdges.values()].filter((h) => isDetachedWire(h) && faceOfWire(mesh, h) !== null);

describe('lines drawn from a tunnel\'s mouth go where they lie', () => {
    for (const frame of FRAMES) {
        const at = (x: number, y: number) => inFrame(frame, x, y, 1);
        const tol = 1e-6 * frame.scale;
        const weld = (mesh: HalfEdgeMesh, x: number, y: number) =>
            mesh.findVertexAt(at(x, y), tol) ?? mesh.addVertex(at(x, y));
        /** Draw on the arrangement route, or through the legacy cutter directly. */
        const drawOn = (arrangement: boolean) => (mesh: HalfEdgeMesh, a: [number, number], b: [number, number]) =>
            arrangement
                ? sketchDrawSegment(mesh, weld(mesh, ...a), weld(mesh, ...b))
                : kernelLine(mesh, weld(mesh, ...a), weld(mesh, ...b));
        /** One half-edge of every edge lying on the segment a–b. */
        const edgesOn = (mesh: HalfEdgeMesh, a: [number, number], b: [number, number]) => {
            const A = at(...a);
            const B = at(...b);
            const on = (p: Vector3) => Math.abs(p.distanceTo(A) + p.distanceTo(B) - A.distanceTo(B)) < tol;
            const ids = new Set<string>();
            for (const h of mesh.halfEdges.values()) {
                if (on(h.vertex.position) && on(h.twin!.vertex.position) && !ids.has(h.twin!.id)) ids.add(h.id);
            }
            return ids;
        };
        /** The 3 × 3 × 1 box with the window (1.2–1.8, 0.3–0.7) pushed through it. */
        const tunneledBox = () => {
            const mesh = new HalfEdgeMesh();
            const { cap, inner } = buildWindowedBox(mesh, frame);
            expect(subRegionOffset(mesh, cap, inner, -1.5 * frame.scale).path).toBe('through-cut');
            expect(counts(mesh)).toBe(TUNNELED_BOX);
            return mesh;
        };

        describe(frame.name, () => {
            for (const arrangement of [false, true]) {
                const route = arrangement ? 'arrangement route' : 'legacy path';

                // On the arrangement route in the z-up frame the rim comes
                // back in float32 and the stroke passes the rim's corner
                // a hair off it; the draw is declined to the kernel's
                // cutter, which splits there (census row D3).
                it(`a line from the mouth's corner along the cap lies in the cap (${route})`, () => {
                    const draw = drawOn(arrangement);
                    const mesh = tunneledBox();
                    const cap = capAt(mesh, frame);
                    // From the mouth's corner (1.8, 0.3), along its rim to
                    // the corner (1.2, 0.3), and on along the cap.
                    draw(mesh, [1.8, 0.3], [0.6, 0.3]);

                    expect(strict(mesh, true)).toEqual([]);
                    expect(mesh.findHalfEdge(weld(mesh, 1.8, 0.3), weld(mesh, 0.6, 0.3)), 'no edge over the rim').toBeFalsy();
                    const wire = mesh.findHalfEdge(weld(mesh, 1.2, 0.3), weld(mesh, 0.6, 0.3))!;
                    expect(wire, 'the line on the cap').toBeTruthy();
                    // ADR-109 phase 4: a wire lying in the cap (in the rings,
                    // in no face loop).
                    expect(faceOfWire(mesh, wire), 'in the cap').toBe(cap);
                });
            }

            for (const arrangement of [false, true]) {
                const route = arrangement ? 'arrangement route' : 'legacy path';

                it(`two lines through the open rim, either side of the wall, are not in the wall; erasing one is clean (${route})`, () => {
                    const draw = drawOn(arrangement);
                    const erase = arrangement ? eraseEdges : eraseEdgeByEdge;
                    const mesh = tunneledBox();
                    draw(mesh, [1.8, 0.3], [0.6, 0.3]);
                    // The stroke ran along the mouth's rim, so erasing it
                    // erases the cap and the tunnel wall under that edge.
                    erase(mesh, edgesOn(mesh, [1.8, 0.3], [0.6, 0.3]));
                    expect(strict(mesh)).toEqual([]);
                    expect(capAt(mesh, frame), 'the cap is gone').toBeNull();

                    // Across the open rim x = 1.2 at (1.2, 0.4), from over
                    // the box's material to over the tunnel.
                    draw(mesh, [0.6, 0.3], [1.8, 0.5]);
                    expect(strict(mesh)).toEqual([]);
                    expect(labeled(mesh), 'no line threaded into the wall').toHaveLength(0);
                    for (const end of [[0.6, 0.3], [1.8, 0.5]] as [number, number][]) {
                        const h = mesh.findHalfEdge(weld(mesh, 1.2, 0.4), weld(mesh, ...end))!;
                        // Over the tunnel, the line and the rim beside it close half of
                        // the mouth, as a line across an open box closes half its top.
                        const faces = [h.face, h.twin!.face].filter((f) => f !== null);
                        expect(faces, `the line to ${end}`).toHaveLength(arrangement && end[0] === 1.8 ? 1 : 0);
                    }

                    draw(mesh, [1.2, 0.3], [0.6, 0.7]);
                    expect(strict(mesh)).toEqual([]);
                    expect(labeled(mesh)).toHaveLength(0);

                    erase(mesh, edgesOn(mesh, [1.2, 0.3], [0.6, 0.7]));
                    expect(strict(mesh)).toEqual([]);
                    expect(labeled(mesh)).toHaveLength(0);
                });
            }
        });
    }
});

describe('two lines through a vertex in the middle of an open rim (legacy path)', () => {
    for (const frame of FRAMES) {
        const at = (x: number, y: number, z: number) => inFrame(frame, x, y, z);

        it(`${frame.name}: one over the opening, one outside, either order`, () => {
            for (const outsideFirst of [false, true]) {
                // A 4 × 3 × 2 box with its top deleted, and a vertex in the
                // middle of the rim edge y = 0.
                const mesh = new HalfEdgeMesh();
                addPolygonPrismShell(mesh, [at(0, 0, 0), at(4, 0, 0), at(4, 3, 0), at(0, 3, 0)], 2 * frame.scale);
                const top = [...mesh.faces.values()].filter((f) =>
                    mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(localZ(v.position, frame) - 2) < 1e-9));
                expect(top).toHaveLength(1);
                mesh.deleteEntities(new Set([top[0].id]));
                const mid = mesh.splitEdgesBySegment(at(2, -0.5, 2), at(2, 0.5, 2))[0];
                const inside = mesh.addVertex(at(2, 1.5, 2));
                const outside = mesh.addVertex(at(2, -1, 2));

                for (const tip of outsideFirst ? [outside, inside] : [inside, outside]) {
                    kernelLine(mesh, mid, tip);
                }

                expect(strict(mesh), `outside first: ${outsideFirst}`).toEqual([]);
                expect(labeled(mesh)).toHaveLength(0);
                for (const tip of [inside, outside]) {
                    const h: HalfEdge = mesh.findHalfEdge(mid, tip)!;
                    expect(h.face).toBeNull();
                    expect(h.twin!.face).toBeNull();
                }
                eraseEdgeByEdge(mesh, new Set([mesh.findHalfEdge(mid, outside)!.id]));
                expect(strict(mesh)).toEqual([]);
                expect(labeled(mesh)).toHaveLength(0);
            }
        });
    }
});

function localZ(p: Vector3, frame: Frame): number {
    return p.clone().applyMatrix4(frame.matrix.clone().invert()).z / frame.scale;
}

/** The holed face on the box's top (local z = 1), if any. */
function capAt(mesh: HalfEdgeMesh, frame: Frame): Face | null {
    return [...mesh.faces.values()].find((f) => f.innerLoops.length > 0
        && mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(localZ(v.position, frame) - 1) < 1e-9)) ?? null;
}
