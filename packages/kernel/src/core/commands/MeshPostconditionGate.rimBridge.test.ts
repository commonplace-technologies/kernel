/**
 * ADR-080 W13 — the flagship conversion: an earlier rim-bridge
 * gesture on the LEGACY substrate went from silent corruption to a
 * REFUSED gesture, and (ADR-109 phase 4, 2026-10-04) to a clean commit:
 * the bridge is a wire lying in the face, in the vertex rings and in no
 * face loop, so the legacy draw no longer threads the hole's ring into
 * the outline. The hole stays an inner loop; the Euler count skips it
 * (decision, 2026-10-04).
 *
 * The rationale: a legacy-substrate postcondition turns silent
 * corruption into a refused gesture. It does not close the corrupting
 * path, but it removes what made it dangerous: the gesture failing
 * silently and leaving the file invalid.
 *
 * Fixture mirrors the limitation regression
 * (tunneled cuboid, legacy cutter, outer-corner → hole-rim bridge chord).
 * THIS test pins the production consequence through the command loop
 * with the gate armed, on both substrates.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { isDetachedWire } from '../half-edge/VertexRing';
import { effectiveH } from '../half-edge/FaceRegion.testutil';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { subRegionOffset } from '../half-edge/SubRegionExtrude';
import { loadKernel } from '../kernelLoad';
import { loadRailSweep } from '../scene/railSweepLoader';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { MeshHistory } from './MeshHistory';
import { SnapshotCommand } from './MeshCommands';
import {
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
    _resetMeshPostconditionGate,
    type MeshPostconditionRefusal,
} from './MeshPostconditionGate';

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

/** Tunneled cuboid, authored pure-legacy (the legacy cutter), validator-clean. */
function buildTunneledCuboid(): HalfEdgeMesh {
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
    if (r.path !== 'through-cut') throw new Error('fixture: expected through-cut');
    if (validateMesh(m).length > 0) throw new Error('fixture: expected clean mesh');
    return m;
}

describe('W13 flagship: rim-bridge on legacy — a refused gesture until ADR-109 phase 4, a clean commit since', () => {
    beforeAll(async () => {
        await loadKernel();
        await loadRailSweep(); // the kernel's Boolean composes a committed push
    }, 30000);

    let refusals: MeshPostconditionRefusal[];

    beforeEach(() => {
        setMeshPostconditionGate(true);
        refusals = [];
        setMeshPostconditionRefusalHandler(r => refusals.push(r));
    });

    afterEach(() => {
        _resetMeshPostconditionGate();
    });

    it('the bridge chord commits on the legacy substrate: a wire, the hole kept, H 2 → 1, no refusal', () => {
        const mesh = buildTunneledCuboid();
        const cm = new MeshHistory();
        expect(effectiveH(mesh)).toBe(2);

        // The user gesture: outer corner (2,0,1) → hole-rim corner, on
        // the legacy substrate — before ADR-109 phase 4 the gate refused it.
        let chain: HalfEdge[] = [];
        cm.execute(new SnapshotCommand(mesh, () => {
            chain = sketchDrawSegment(mesh, 
                weld(mesh, 2, 0, 1),
                weld(mesh, HOLE.x1, HOLE.y0, 1),
            );
        }, 'Draw Line'));

        expect(refusals).toHaveLength(0);
        expect(cm.getUndoStackSize()).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
        expect(chain).toHaveLength(1);
        expect(isDetachedWire(chain[0])).toBe(true);
        expect(effectiveH(mesh)).toBe(1);
        const top = facesAtZ(mesh, 1);
        expect(top).toHaveLength(1);
        expect(top[0].innerLoops).toHaveLength(1);
    });

    it('the SAME gesture on the arrangement substrate commits cleanly through the armed gate (no false refusal)', () => {
        const mesh = buildTunneledCuboid();
        const cm = new MeshHistory();
        // The arrangement route (what the line tool calls): the cluster sync
        // produces the correct kill-hole-by-bridge pinch.
        cm.execute(new SnapshotCommand(mesh, () => {
            sketchDrawSegment(
                mesh,
                weld(mesh, 2, 0, 1),
                weld(mesh, HOLE.x1, HOLE.y0, 1),
            );
        }, 'Draw Line'));

        // Correct result commits; the armed gate must not manufacture a
        // refusal on a validator-clean commit.
        expect(validateMesh(mesh)).toEqual([]);
        expect(refusals).toHaveLength(0);
        expect(cm.getUndoStackSize()).toBe(1);
        // H 2→1: the bridge (a wire) joins the top hole to the outline;
        // the hole stays an inner loop and H skips it.
        expect(effectiveH(mesh)).toBe(1);
    });
});
