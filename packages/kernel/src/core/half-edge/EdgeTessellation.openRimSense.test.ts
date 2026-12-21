/**
 * A whole-circle rail of a wall whose OTHER rim is a chain of open arcs
 * (the rim split where another body met it) walks opposite that chain:
 * the two rims of a closed band run opposite ways. The centroid rule read
 * this blind hole's wall over its floor as a cylinder's wall under its
 * cap, so both rims ran one way, the floor faced into the solid and the
 * hole counted as material (DeepCAD 0091-00917120 at scale 1: Subtract
 * refused `bsp-holed-curved-face`, the exact engine "boundary cannot be
 * read").
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { meshDifference } from '../bsp/MeshBoolean';
import { sampleHalfEdgeAtParameters, selfLoopArcForward } from './EdgeTessellation';
import fixture from './EdgeTessellation.openRimSense.fixture.json';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { computeSignedVolume, validateMesh } from './MeshValidator';

const load = (j: unknown) => { const m = new HalfEdgeMesh(); m.fromJSON(j as never); return m; };
const T = Array.from({ length: 33 }, (_, i) => i / 32);

describe('self-loop rail opposite an open-arc rim', () => {
    // The open-rim reader rides in the developed-arc chunk.
    let host: HalfEdgeMesh, loop: HalfEdge[], ring: HalfEdge;
    beforeAll(async () => {
        await loadDevelopedArcEvaluator();
        host = load(fixture.host);
        const wall = [...host.faces.values()].find((f) => f.surface.kind === 'trimmed-rail')!;
        loop = host.getFaceEdges(wall, 'outer');
        ring = loop.find((h) => h.twin?.vertex === h.vertex)!;
    });

    it('the wall loop winds round its axis zero times', () => {
        const c = ring.curve;
        if (c.type !== 'arc') throw new Error('the rail is a circle');
        const n = c.normal.clone().normalize();
        const e1 = c.refAxis.clone().normalize();
        const e2 = n.clone().cross(e1);
        let turn = 0;
        let prev: number | null = null;
        for (const h of loop) {
            for (const p of sampleHalfEdgeAtParameters(h, T)) {
                const d = p.clone().sub(c.center);
                const a = Math.atan2(d.dot(e2), d.dot(e1));
                if (prev !== null) {
                    let da = a - prev;
                    if (da > Math.PI) da -= 2 * Math.PI;
                    if (da < -Math.PI) da += 2 * Math.PI;
                    turn += da;
                }
                prev = a;
            }
        }
        expect(Math.abs(turn)).toBeLessThan(1e-6);
        expect(selfLoopArcForward(ring)).toBe(!selfLoopArcForward(ring.twin!));
    });

    it('the solid is valid and the box cut goes through', () => {
        expect(validateMesh(host, '+1', { expectClosed: true })).toEqual([]);
        const v = computeSignedVolume(host);
        const r = meshDifference(host, load(fixture.cutter), { refitCurvedFaces: true });
        expect(r.ok).toBe(true);
        if (r.ok) expect(computeSignedVolume(r.mesh)).toBeLessThan(v);
    });
});
