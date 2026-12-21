// Regression for docs/limitations/live/adr-108-k9-row-3-fillet-rounds-one-straight-edge-between-two-flat-face.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type HalfEdge } from '../HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from '../MeshValidator';
import { addPolygonPrismShell } from '../CuboidBuilder';
import { ellipseRailsSupported, filletSolidEdge } from '../SolidEdgeFillet';

// ---------------------------------------------------------------------------
// ADR-108 K9 row 3 — the solid-edge fillet's scope (live entry in the limitations list)
// ---------------------------------------------------------------------------
describe('regression: ADR-108 K9 row 3 — a solid-edge fillet; vertex blends, oblique end faces and radii past the faces are refused', () => {
    const prism = (base: Array<[number, number]>, h: number) => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, base.map(([x, y]) => new Vector3(x, y, 0)), h);
        return mesh;
    };
    const edgeAt = (mesh: HalfEdgeMesh, a: [number, number, number], b: [number, number, number]) =>
        mesh.findHalfEdge(mesh.findVertexAt(new Vector3(...a), 1e-9)!, mesh.findVertexAt(new Vector3(...b), 1e-9)!)!;
    const refused = (mesh: HalfEdgeMesh, edge: HalfEdge, r: number) => {
        const before = JSON.stringify(mesh.toJSON());
        const res = filletSolidEdge(mesh, edge, r);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        if (!('ok' in res)) throw new Error('expected a refusal');
        return res;
    };

    it('positive control: a box edge becomes a rounded face (closed form volume)', () => {
        const mesh = prism([[0, 0], [3, 0], [3, 2], [0, 2]], 1.5);
        const res = filletSolidEdge(mesh, edgeAt(mesh, [0, 0, 1.5], [3, 0, 1.5]), 0.4);
        expect('ok' in res).toBe(false);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.abs(computeSignedVolume(mesh) - (9 - 3 * 0.16 * (1 - Math.PI / 4)))).toBeLessThan(3 * 0.63 * 0.005);
    });

    it('an end of the edge where the end face is curved needs a vertex blend', () => {
        const mesh = prism([[0, 0], [3, 0], [3, 2], [0, 2]], 1.5);
        filletSolidEdge(mesh, edgeAt(mesh, [0, 0, 1.5], [3, 0, 1.5]), 0.4);
        expect(refused(mesh, edgeAt(mesh, [0, 0, 0], [0, 0, 1.1]), 0.2).reason).toBe('vertex-blend');
    });

    // When ADR-107 slice 2 (ellipse rails) is in, this flips: the
    // leaning end faces get ellipse ends (`SolidEdgeFillet.test.ts`'s
    // "end faces at an angle" block runs then). Retire the refusal from
    // the limitations list entry at that point.
    it.runIf(!ellipseRailsSupported(new HalfEdgeMesh()))('an end face not square to the edge is refused (an ellipse rail, ADR-107 slice 2)', () => {
        const mesh = prism([[0, 0], [4, 0], [3, 2], [1, 2]], 1.5);
        expect(refused(mesh, edgeAt(mesh, [0, 0, 1.5], [4, 0, 1.5]), 0.3).reason).toBe('end-face-not-square');
    });

    it('a radius past the faces is refused with the largest that fits', () => {
        const mesh = prism([[0, 0], [3, 0], [3, 2], [0, 2]], 1.5);
        const res = refused(mesh, edgeAt(mesh, [0, 0, 1.5], [3, 0, 1.5]), 1.6);
        expect(res.reason).toBe('radius-too-large');
        expect(res.maxRadius).toBeCloseTo(1.5, 5);
    });
});