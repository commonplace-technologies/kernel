// Regression for docs/limitations/retired/three-crossing-cylinders-at-building-scale-came-back-faceted-adr-108-k.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { validateMesh } from '../MeshValidator';
import { meshUnion } from '../../bsp/MeshBoolean';
import type { TrimmedRailRefitReport } from '../../bsp/TrimmedRailRefit';
import { monogonHost } from '../../bsp/TrimmedRailRefit.testutil';

// ADR-108 K4 — three crossing cylinders (radii 5, 4.5, 4 on three
// crossing axes) union with every wall curved and the eight triple points
// solved, axis-aligned and in a turned off-origin frame
// (`TrimmedRailRefit.k4.test.ts`). At building scale (×25, tilted, ~360 off
// the origin) one wall's loop crosses itself in `(u, v)` next to a triple
// point: the shared curve's tessellation runs a hair past the triple
// vertex before its end. Validate-or-bail returns the faceted result.
// CLOSED 2026-10-14: a sample of the first union's exact z ∩ x curve lay
// a hair past the triple point the second cut put beside it (the BSP left
// it outside the third wall's facets). Step 2c of the re-fit now also
// re-places a vertex that was already on two walls and steps back along
// their curve. The assertion previously sat as `it.fails`.
describe('regression: three crossing cylinders at building scale come back faceted (ADR-108 K4, found 2026-10-04) — CLOSED 2026-10-14', () => {
    const spin = new Vector3(1, 2, 3).normalize();
    const k = 25, tilt = 1.9, origin = new Vector3(300, -200, 40);
    const D = (x: number, y: number, z: number) => new Vector3(x, y, z).applyAxisAngle(spin, tilt);
    const P = (x: number, y: number, z: number) => D(x, y, z).multiplyScalar(k).add(origin);
    const union3 = () => {
        const z = monogonHost('z', { radius: 5 * k, height: 20 * k, center: P(0, 0, -10), axis: D(0, 0, 1) });
        const x = monogonHost('x', { radius: 4.5 * k, height: 20 * k, center: P(-10, 0, 0), axis: D(1, 0, 0) });
        const y = monogonHost('y', { radius: 4 * k, height: 20 * k, center: P(0, -10, 0), axis: D(0, 1, 0) });
        const empty = (): TrimmedRailRefitReport => ({ refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 });
        const first = meshUnion(z.mesh, x.mesh, { refitCurvedFaces: true, refitReport: empty() });
        if (!first.ok) throw new Error('first Boolean failed');
        const report = empty();
        const r = meshUnion(first.mesh, y.mesh, { refitCurvedFaces: true, refitReport: report });
        if (!r.ok) throw new Error('second Boolean failed');
        return { mesh: r.mesh, report };
    };

    it('every wall is re-fitted, and the result is a valid closed solid', () => {
        const { mesh, report } = union3();
        expect(report.stillFacetedCount).toBe(0);
        expect(report.bailed).toEqual([]);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    }, 300_000);
});