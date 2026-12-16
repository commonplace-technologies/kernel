/**
 * A STEP body's hair edges: straight edges between two vertices the file
 * writes as distinct entities at one point to rounding (ABC 0007 00070634:
 * eight 1e-19 m lines round an octagon between flat faces). Each such
 * pair is one vertex, and the edge is left out of its faces' loops
 * (`stepBrep.ts`): kept, it is an edge of no length, which the kernel's
 * edits leave unpartnered.
 */
import type { StepValue } from '../../StepFile';
import { UNIT_ZERO } from '../../../math/tolerances/basis';
import type { StepGeometry } from './stepGeometry';
import { hypot3 } from '../../../math/hypot';

const refId = (v: StepValue | undefined): number | null => (v?.k === 'ref' ? v.id : null);
const listOf = (v: StepValue | undefined): readonly StepValue[] => (v?.k === 'list' ? v.items : []);

/**
 * Each vertex entity of a hair edge of the faces `faces`, by the vertex it
 * is one with (the first of them read); others are not in the map.
 * @internal
 */
export function hairVertices(g: StepGeometry, faces: readonly StepValue[]): Map<number, number> {
    const parent = new Map<number, number>();
    const find = (x: number): number => { let r = x; while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!; return r; };
    for (const fv of faces) {
        const f = g.entity(fv, 'face');
        for (const bv of listOf(f.args[1])) {
            const loop = g.entity(g.entity(bv, 'bound').args[1], 'loop');
            if (loop.type !== 'EDGE_LOOP') continue;
            for (const oe of listOf(loop.args[1])) {
                const e = g.entity(g.entity(oe, 'ORIENTED_EDGE').args[3], 'EDGE_CURVE');
                const a = refId(e.args[1]), b = refId(e.args[2]);
                if (e.type !== 'EDGE_CURVE' || a === null || b === null || a === b || g.entity(e.args[3], 'curve').type !== 'LINE') continue;
                const pa = g.point(g.entity(e.args[1], 'VERTEX_POINT').args[1]), pb = g.point(g.entity(e.args[2], 'VERTEX_POINT').args[1]);
                const size = Math.max(...pa.map(Math.abs), ...pb.map(Math.abs));
                if (hypot3(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]) > UNIT_ZERO * size) continue;
                const ra = find(a), rb = find(b);
                if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
            }
        }
    }
    return new Map([...parent.keys()].map((x) => [x, find(x)]));
}
