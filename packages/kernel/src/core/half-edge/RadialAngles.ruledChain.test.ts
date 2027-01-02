/**
 * The direction in which a twisted face with a corner along one of its
 * sides (`ruled-chain`) leaves that side: read off its own surface. Its
 * average normal is on the other side of the face near one corner of a
 * strong twist, and turned the direction round (fuzz hunt 86bcf49a00).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { edgeFrame, memberAngles, memberTangent } from './RadialAngles';

beforeAll(async () => { await loadKernel(); }, 60_000);

type P = [number, number, number];
/** Four corners in order, the side from the first to the second split at its middle. */
const quads: [string, [P, P, P, P]][] = [
    ['a strong twist', [[4, 1, 0], [1, 2, 0], [6, 1, 0], [0, 0, -1]]],
    ['a slight twist', [[0, 0, 0], [4, 0, 0], [4, 3, 0.3], [0, 3, 0]]],
    ['a quarter turn', [[0, 0, 0], [4, 0, 0], [4, 0, 3], [0, 3, 0]]],
];

describe.each(quads)('%s', (_name, quad) => {
    it('leaves its split side toward the far side, at each piece', () => {
        const mesh = new HalfEdgeMesh();
        const v = quad.map((p) => mesh.addVertex(new Vector3(...p)));
        v.forEach((a, i) => mesh.makeFaceEdge(a, v[(i + 1) % 4]));
        expect(mesh.faces.size).toBe(1);
        const [a, b, c, d] = v.map((x) => x.position);
        mesh.splitEdge(mesh.findHalfEdge(v[0], v[1])!, a.clone().lerp(b, 0.5));
        const face = [...mesh.faces.values()][0];
        expect(face.surface.kind).toBe('ruled-chain');
        const along = b.clone().sub(a).normalize();
        let read = 0;
        for (const h of mesh.getFaceHalfEdges(face)) {
            const frame = edgeFrame(mesh, h)!;
            const t = frame.p.clone().sub(a).dot(along) / a.distanceTo(b);
            if (frame.p.distanceTo(a.clone().lerp(b, t)) > 1e-9) continue;
            // The ruling there runs to the same place along the far side.
            const out = d.clone().lerp(c, t).sub(frame.p);
            out.addScaledVector(along, -out.dot(along)).normalize();
            const tangent = memberTangent(mesh, h, h, frame)!;
            expect(tangent.distanceTo(out)).toBeLessThan(1e-9);
            expect(memberAngles(mesh, [h])).toEqual([0]);
            read++;
        }
        expect(read).toBe(2);
    });
});
