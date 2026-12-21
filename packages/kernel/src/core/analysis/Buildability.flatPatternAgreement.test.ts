/**
 * One verdict on whether a ruled face is
 * twisted. Buildability (the Patch tool's preview, the Flat Pattern
 * panel's class) and the flat pattern itself must agree: a face built
 * as one sheet unrolls exactly, a twisted face is cut into strips.
 *
 * Before, Buildability read `|K|·L² ≤ 1e-4` off eight curvature samples
 * while the flat pattern read the torsal test of `classifyDevelopment`:
 * a 1 m quad with a corner lifted 3 mm was "one bent sheet" in the panel
 * and three strips on the page.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { hasRails } from '../half-edge/FaceSurface';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { buildClassOf } from './Buildability';
import { flatPieceOfFace } from './FlatPattern';

beforeAll(async () => { await loadHostPatchImpl(); });

/** A unit quad, corner (1, 1) lifted by `h`; with `cubic`, its rails are cubic Béziers. */
function liftedQuad(h: number, cubic: boolean): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const pts = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 1, h), new Vector3(0, 1, 0)];
    const vs = pts.map((p) => mesh.addVertex(p));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
    const face = [...mesh.faces.values()].at(-1)!;
    if (cubic && hasRails(face.surface)) {
        for (const he of [face.surface.railA, face.surface.railB] as HalfEdge[]) {
            const o = he.twin!.vertex.position, d = he.vertex.position;
            const at = (t: number) => o.clone().lerp(d, t);
            const c = { type: 'bezier-cubic' as const, controls: [at(0), at(1 / 3), at(2 / 3), at(1)] as [Vector3, Vector3, Vector3, Vector3] };
            he.curve = c;
            he.twin!.curve = { ...c, controls: [...c.controls].reverse() as [Vector3, Vector3, Vector3, Vector3] };
        }
    }
    return { mesh, face };
}

const LIFTS = [1e-10, 1e-7, 1e-6, 2e-6, 3e-6, 1e-5, 1e-4, 0.001, 0.003, 0.01, 0.03, 0.1];

describe.each([['straight', false], ['cubic', true]] as const)('Buildability agrees with the flat pattern — %s rails', (_n, cubic) => {
    it.each(LIFTS)('lifted %s', (h) => {
        const { mesh, face } = liftedQuad(h, cubic);
        expect(face.surface.kind).toBe('ruled');
        const cls = buildClassOf(mesh, face);
        const piece = flatPieceOfFace(mesh, face);
        const exact = typeof piece !== 'string' && piece.exact;
        expect({ h, cls, exact }).toEqual({ h, cls, exact: cls !== 'twisted-ruled' });
    });

    it('a 3 mm lift is twisted, in strips', () => {
        const { mesh, face } = liftedQuad(0.003, cubic);
        expect(buildClassOf(mesh, face)).toBe('twisted-ruled');
        const piece = flatPieceOfFace(mesh, face);
        expect(typeof piece === 'string' || !piece.exact).toBe(true);
    });
});
