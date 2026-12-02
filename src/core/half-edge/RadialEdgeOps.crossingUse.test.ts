/**
 * ADR-110 D3 — a face joining an edge between the two faces of a use
 * already there, on the side opposite another face, would part that use.
 *
 * Around the upright x = y = 2 of the box [0, 2]³ the box's two faces are
 * one use; a fin outside the box is a second. A sheet reaching into the
 * box on the same edge puts a face between the box's two on the other
 * side as well: the box's use would pair two faces that are not radially
 * next to each other (validator rule 29). The decision of 2026-10-24
 * pairs the faces on an edge again rather than refusing (found by
 * the tool fuzzer, `rectangle-radial-ring-not-adjacent`, a rectangle
 * drawn through the ground), but here no pairing keeps the box's two
 * faces together, and parting them leaves the box open under `twin`
 * walks: no solid for the compositor, the Booleans or Solidify, volume
 * 0. So the faces are not paired again where that would open a closed
 * shell (decision 2026-10-24, plan 110 follow-ups): the second sheet
 * is refused (`overlapping-use`), nothing changes, and the drawing path
 * keeps it apart. The re-pairing itself is pinned with no closed shell on
 * the edge by `RadialEdgeOps.sheetThroughFace.test.ts`. Either order of
 * the two sheets; three frames.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addOrientedCuboidShell } from './CuboidBuilder';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { EdgeUseRejection } from './RadialEdgeOps';
import { findSolidShells } from './DisjointShells';
import { collectRadialRing } from './RadialRingCore';
import { RADIAL_FRAMES, addQuadSheet, at, halfFromTo, joinUse, vertexAt, type RadialFrame } from './RadialFixtures.testutil';

const EVERY_RULE = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
    checkRadialRing: true,
    checkComplexCounts: true,
} as const;

function box(f: RadialFrame): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addOrientedCuboidShell(mesh, [at(f, 0, 0, 0), at(f, 2, 0, 0), at(f, 2, 2, 0), at(f, 0, 2, 0)], 2 * f.s);
    return mesh;
}

/** A sheet on the upright x = y = 2, leaving it along (dx, dy); joined, or the rejection. */
function sheetOnUpright(mesh: HalfEdgeMesh, f: RadialFrame, dx: number, dy: number): unknown {
    const lo = vertexAt(mesh, at(f, 2, 2, 0));
    const hi = vertexAt(mesh, at(f, 2, 2, 2));
    const { vs } = addQuadSheet(mesh, [at(f, 2, 2, 0), at(f, 2, 2, 2), at(f, 2 + dx, 2 + dy, 2), at(f, 2 + dx, 2 + dy, 0)]);
    try {
        joinUse(mesh, halfFromTo(mesh, lo, hi), halfFromTo(mesh, vs[0], vs[1]));
        return null;
    } catch (e) {
        return e;
    }
}

const OUTSIDE: [number, number] = [1.2 * Math.cos(Math.PI / 9), -1.2 * Math.sin(Math.PI / 9)];
const INSIDE: [number, number] = [-0.8, -0.8];

for (const [frame, f] of Object.entries(RADIAL_FRAMES)) {
    describe(frame, () => {
        it('a sheet into the box joins the upright alone (a ring of three)', () => {
            const mesh = box(f);
            expect(sheetOnUpright(mesh, f, ...INSIDE)).toBeNull();
            expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
        });

        for (const [what, first, second] of [
            ['a fin outside, then a sheet into the box', OUTSIDE, INSIDE],
            ['a sheet into the box, then a fin outside', INSIDE, OUTSIDE],
        ] as const) {
            it(`${what}: the second is refused, nothing changes, and the box stays a solid`, () => {
                const mesh = box(f);
                expect(sheetOnUpright(mesh, f, ...first)).toBeNull();
                const target = halfFromTo(mesh, vertexAt(mesh, at(f, 2, 2, 0)), vertexAt(mesh, at(f, 2, 2, 2)));
                const lo = vertexAt(mesh, at(f, 2, 2, 0));
                const hi = vertexAt(mesh, at(f, 2, 2, 2));
                const [dx, dy] = second;
                const { vs } = addQuadSheet(mesh, [at(f, 2, 2, 0), at(f, 2, 2, 2), at(f, 2 + dx, 2 + dy, 2), at(f, 2 + dx, 2 + dy, 0)]);
                const before = JSON.stringify(mesh.toJSON());
                let thrown: unknown = null;
                try { joinUse(mesh, halfFromTo(mesh, lo, hi), halfFromTo(mesh, vs[0], vs[1])); } catch (e) { thrown = e; }
                expect(thrown).toBeInstanceOf(EdgeUseRejection);
                expect((thrown as EdgeUseRejection).reason).toBe('overlapping-use');
                expect(JSON.stringify(mesh.toJSON())).toBe(before);
                expect(mesh.faces.size).toBe(8);
                expect(collectRadialRing(target, mesh.loopWalkBound(), 'test')).toHaveLength(3);
                const { solids } = findSolidShells(mesh);
                expect(solids).toHaveLength(1);
                expect(solids[0].size).toBe(6);
                expect(computeSignedVolume(mesh)).toBeCloseTo(8 * f.s ** 3, 6);
                expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
            });
        }
    });
}
