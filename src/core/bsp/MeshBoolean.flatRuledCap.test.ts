/**
 * A flat `ruled` face with a curved rail, in the BSP pass. DeepCAD
 * 0041-00410721 at scale 1 pushes a D-shaped profile whose cap is a ruled
 * face from the D's line to its 130° arc. The pass strip-tessellated it on
 * its rulings, which cross past the quarter turn, so the Union the BSP
 * engine answered (the exact engine then refused, `sew:more-than-two-uses`)
 * carried a fan of cap triangles lying over one another, and the Subtract
 * after it was refused: its merge made a loop that crosses itself.
 * `isFlatRuledFace` sends such a face to the planar path.
 */
import { Vector3 } from '../math/linear';
import { describe, expect, it } from 'vitest';

import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { isFlatRuledFace } from '../half-edge/FlatRailPair';
import fixture from './MeshBoolean.flatRuledCap.fixture.json';
import { meshUnion } from './MeshBoolean';
import { tessellateMeshForBsp } from './TessellationGateway';

function load(json: unknown): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    m.fromJSON(json as never);
    return m;
}

const volumeOf = (m: HalfEdgeMesh) => computeMassProperties(m).volume ?? NaN;

describe('a flat ruled cap with an arc rail', () => {
    it('is read as flat: the two D-shaped profiles\' caps, not their arc walls', () => {
        const a = load(fixture.a);
        const flat = [...a.faces.values()].filter((f) => isFlatRuledFace(a, f));
        expect(flat).toHaveLength(4);
        for (const f of flat) expect(f.surface.kind).toBe('ruled');
        const walls = [...a.faces.values()].filter((f) => f.surface.kind === 'ruled' && 'railA' in f.surface
            && f.surface.railA.curve.type === 'arc' && !flat.includes(f));
        expect(walls).toHaveLength(2);
    });

    it('tessellates without a triangle over another', () => {
        const a = load(fixture.a);
        const soup = tessellateMeshForBsp(a, 'A');
        for (const f of [...a.faces.values()].filter((g) => isFlatRuledFace(a, g))) {
            // Folded, some triangles face the other way: their areas sum to
            // more than the area they enclose together.
            let abs = 0;
            const signed = new Vector3();
            for (const p of soup) {
                if (p.sourceFace?.faceId !== f.id) continue;
                const [x, y, z] = p.vertices;
                const n = new Vector3().subVectors(y, x).cross(new Vector3().subVectors(z, x));
                abs += n.length() / 2;
                signed.addScaledVector(n, 0.5);
            }
            expect(abs).toBeGreaterThan(0);
            expect(abs / signed.length()).toBeCloseTo(1, 9);
        }
    });

    it('the Union the BSP engine answers is the two solids\' volume, its caps re-fitted whole', () => {
        const a = load(fixture.a);
        const b = load(fixture.b);
        const expected = volumeOf(a) + volumeOf(b); // they touch along a face only
        const r = meshUnion(a, b, { refitCurvedFaces: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(volumeOf(r.mesh) / expected).toBeCloseTo(1, 9);
        // Folded, the result had 88 faces, most of them cap triangles.
        expect(r.mesh.faces.size).toBe(14);
    });
});
