/**
 * A STEP solid with a face between two straight edges that join the same
 * two vertices (`stepHairEdges.ts`), read whole.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../../../math/linear';
import { HalfEdgeMesh } from '../../../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../../../half-edge/CuboidBuilder';
import { computeSignedVolume } from '../../../half-edge/MeshValidator';
import { meshOf } from '../../../half-edge/ModelTable';
import { exportPlacements } from '../../../../../../kernel-step/src/StepExporter';
import { readStepBodies } from '../stepBodies';

/** A box's STEP, one of its edges parted in two with a face of no area between them; the second written `turned` or not. */
function parted(turned: boolean): string {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(), max: new Vector3(1, 2, 3) });
    const { text } = exportPlacements([{ mesh, world: new Matrix4() }], { projectName: 'Test', author: '', timestamp: new Date('2026-12-24T00:00:00Z') });
    const [, id, name, a, b, curve, sense] = /#(\d+)\s*=\s*EDGE_CURVE\s*\(\s*('[^']*')\s*,\s*#(\d+)\s*,\s*#(\d+)\s*,\s*#(\d+)\s*,\s*(\.[TF]\.)\s*\)/.exec(text)!;
    const uses = [...text.matchAll(new RegExp(`#(\\d+)\\s*=\\s*ORIENTED_EDGE\\s*\\([^;]*#${id}\\s*,\\s*\\.([TF])\\.\\s*\\)`, 'g'))];
    expect(uses).toHaveLength(2);
    const [first, second] = uses.map((u) => ({ entity: u[0], id: u[1], forward: u[2] === 'T' }));
    const n = Math.max(...[...text.matchAll(/#(\d+)\s*=/g)].map((m) => +m[1]));
    const flag = (x: boolean) => (x ? '.T.' : '.F.');
    // The second face takes the new edge; the face between runs each edge against its other use.
    const plane = /#(\d+)\s*=\s*PLANE/.exec(text)![1];
    const added = [
        `#${n + 1} = EDGE_CURVE(${name}, #${turned ? b : a}, #${turned ? a : b}, #${curve}, ${turned ? flag(sense === '.F.') : sense});`,
        `#${n + 2} = ORIENTED_EDGE('', *, *, #${id}, ${flag(!first.forward)});`,
        `#${n + 3} = ORIENTED_EDGE('', *, *, #${n + 1}, ${flag(!second.forward !== turned)});`,
        `#${n + 4} = EDGE_LOOP('', (#${n + 2}, #${n + 3}));`,
        `#${n + 5} = FACE_OUTER_BOUND('', #${n + 4}, .T.);`,
        `#${n + 6} = ADVANCED_FACE('', (#${n + 5}), #${plane}, .T.);`,
    ].join('\n');
    const out = text
        .replace(second.entity, `#${second.id} = ORIENTED_EDGE('', *, *, #${n + 1}, ${flag(second.forward !== turned)})`)
        .replace(/(CLOSED_SHELL\s*\(\s*'[^']*'\s*,\s*\()/, `$1#${n + 6}, `);
    const end = out.lastIndexOf('ENDSEC;');
    return `${out.slice(0, end)}${added}\n${out.slice(end)}`;
}

describe('a face between two straight edges that are one', () => {
    for (const turned of [false, true]) {
        it(`is left out, and its neighbors share the edge (ABC 0007 00078764)${turned ? ', the second written the other way' : ''}`, async () => {
            const r = await readStepBodies(new TextEncoder().encode(parted(turned)));
            if (!r.ok) throw new Error(r.error.message);
            expect(r.bodies).toHaveLength(1);
            expect(r.bodies[0].open).toBe(false);
            const m = meshOf(r.bodies[0].model);
            expect(m.faces.size).toBe(6);
            expect(computeSignedVolume(m)).toBeCloseTo(6, 9);
            expect(r.ledger.filter((e) => e.effect === 'lost' || e.subject === 'faceted faces')).toEqual([]);
        });
    }

    it('is left out, and counted lost, where the body has no other face: it has no area (Thingi10K 388569)', async () => {
        const text = parted(false).replace(/(CLOSED_SHELL\s*\(\s*'[^']*'\s*,\s*\(\s*#\d+)[^)]*\)/, '$1)');
        const r = await readStepBodies(new TextEncoder().encode(text));
        if (!r.ok) throw new Error(r.error.message);
        expect(r.bodies).toEqual([]);
        expect(r.ledger.filter((e) => e.effect === 'lost').map((e) => [e.subject, e.count])).toEqual([['parts', 1], ['faces', 1]]);
    });
});
