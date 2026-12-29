/**
 * A traced face × face curve that turns sharply as it reaches a patch's
 * edge (`boundaryEnd`, FaceMarch.ts). Fuzz hunt fb9ff3ce53: a round rod
 * through a 270° ring of rational bicubic patches. The rod's cut on one
 * patch leaves the patch's edge almost square to the march's last chord,
 * 0.014 long; that span was kept, being short, and the point solved a
 * hair along it fell on the curve's branch past the edge, 1.4e-4 off the
 * patch. The cut then had no exact edge (`imprint:surface-kind-unsupported`).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { imprintCurveOfFaceCurve } from '../half-edge/Imprint';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { loadKernel } from '../kernelLoad';
import { faceFaceCurves } from './FaceIntersection';

const fixture = JSON.parse(readFileSync(new URL('./FaceFaceIntersection.turnAtEdge.fixture.json', import.meta.url), 'utf8'));

describe('a traced curve turning sharply at a patch edge', () => {
    it('ends on the patch, so each cut of the rod across the ring has an exact edge', async () => {
        await loadKernel();
        const ring = new HalfEdgeMesh(); ring.fromJSON(fixture.ring);
        const rod = new HalfEdgeMesh(); rod.fromJSON(fixture.rod);
        const faces = new Map<string, Face>([...ring.faces, ...rod.faces]);
        const wall = [...rod.faces.values()].find((f) => f.surface.kind === 'ruled')!;
        let curves = 0;
        for (const patch of ring.faces.values()) {
            if (patch.surface.kind !== 'rational-bezier-bicubic-patch') continue;
            const res = faceFaceCurves(wall, patch, { faces });
            if (res.kind !== 'intersection') continue;
            for (const fc of res.curves) {
                curves++;
                expect(imprintCurveOfFaceCurve(fc, wall, patch, faces), `${patch.id}`).not.toBeNull();
            }
        }
        expect(curves).toBeGreaterThan(0);
    }, 120_000);
});
