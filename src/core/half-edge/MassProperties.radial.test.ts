/**
 * Mass properties on a mesh whose edges
 * have more than one use (ADR-110).
 *
 * The audit read `shellsOf` / `shellSums` stepping only `he.twin.face` as
 * ignoring the radial ring. Under ADR-110 D5 / D7 a shell IS a cover
 * component, joined through `twin` and not through the ring (each use of
 * an edge is its own twin pair, `RadialEdgeOps.coverComponents`), so the
 * twin step is the reading the rest of the kernel uses: a box with a fin
 * on one edge measures as the closed box plus an open sheet, the volume
 * the signed-volume read gives. Pinned here in three frames.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addOrientedCuboidShell } from './CuboidBuilder';
import { computeMassProperties } from './MassProperties';
import { computeSignedVolume, isMeshClosed } from './MeshValidator';
import { edgeStoresRadialRing } from './RadialRingCore';
import { RADIAL_FRAMES, at } from './RadialFixtures.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { SnapshotCommand } from '../commands/MeshCommands';
import { StrictMeshHistory } from '../commands/MeshHistory.testutil';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';

describe('mass properties with a fin on a box edge (ADR-110 D7)', () => {
    beforeEach(() => { setMeshPostconditionGate(true); });
    afterEach(() => { _resetMeshPostconditionGate(); });

    for (const [name, f] of Object.entries(RADIAL_FRAMES)) {
        it(`${name}: the box is one closed shell of volume 8 s³, the fin an open sheet`, () => {
            const mesh = new HalfEdgeMesh();
            addOrientedCuboidShell(mesh, [at(f, 0, 0, 0), at(f, 2, 0, 0), at(f, 2, 2, 0), at(f, 0, 2, 0)], 2 * f.s);
            const t = (20 * Math.PI) / 180;
            const dx = 1.2 * Math.sin(t), dy = -1.2 * Math.cos(t);
            const c = [at(f, 2, 2, 0), at(f, 2, 2, 2), at(f, 2 + dx, 2 + dy, 2), at(f, 2 + dx, 2 + dy, 0)];
            const cm = new StrictMeshHistory();
            for (let i = 0; i < 4; i++) {
                expect(cm.execute(new SnapshotCommand(mesh, () => {
                    const v1 = resolveDrawVertex(mesh, c[i]);
                    const v2 = resolveDrawVertex(mesh, c[(i + 1) % 4]);
                    if (v1 !== v2) sketchDrawSegment(mesh, v1, v2);
                }, 'Draw Line'))).toBe(true);
            }
            expect(mesh.faces.size).toBe(7);
            const upright = mesh.findHalfEdge(mesh.findVertexAt(c[0], 1e-9 * f.s)!, mesh.findVertexAt(c[1], 1e-9 * f.s)!)!;
            expect(edgeStoresRadialRing(upright)).toBe(true);
            expect(isMeshClosed(mesh)).toBe(true);

            const r = computeMassProperties(mesh);
            const vol = 8 * f.s ** 3;
            expect(r.shells).toHaveLength(2);
            const [boxShell, fin] = r.shells;
            expect(boxShell.closed).toBe(true);
            expect(boxShell.area).toBeCloseTo(24 * f.s ** 2, 6);
            expect(boxShell.volume!).toBeCloseTo(vol, 6);
            expect(fin.closed).toBe(false);
            expect(fin.volume).toBeNull();
            expect(fin.area).toBeCloseTo(2.4 * f.s ** 2, 6);
            // The total sums the closed shell, as the signed-volume read does.
            expect(r.volume!).toBeCloseTo(computeSignedVolume(mesh), 6);
        });
    }
});
