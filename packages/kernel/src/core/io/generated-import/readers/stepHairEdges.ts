/**
 * A STEP body's hair edges: straight edges between two vertices the file
 * writes as distinct entities at one point to rounding (ABC 0007 00070634:
 * eight 1e-19 m lines round an octagon between flat faces). Each such
 * pair is one vertex, and the edge is left out of its faces' loops
 * (`stepBrep.ts`): kept, it is an edge of no length, which the kernel's
 * edits leave unpartnered.
 *
 * And its faces between two straight edges that join the same two vertices
 * (ABC 0007 00078764: a rounded corner whose two rulings the file ends at
 * one vertex each end). A straight edge runs from vertex to vertex, so the
 * two are one, and the face between them has no area: it is left out, and
 * the faces either side of it share the one edge.
 */
import { listOf, refId, type StepValue } from '../../StepFile';
import { UNIT_ZERO } from '../../../math/tolerances/basis';
import type { StepGeometry } from './stepGeometry';
import { hypot3 } from '../../../math/hypot';

/**
 * A body's hair edges and its faces of no area, by entity id.
 * @internal
 */
export interface StepHairs {
    /** Each vertex of a hair edge, by the vertex it is one with. */
    readonly vertices: ReadonlyMap<number, number>;
    /** Each straight edge that is one with another, by that edge, `turned` when the two run opposite ways. */
    readonly edges: ReadonlyMap<number, { edge: number; turned: boolean }>;
    /** The faces between two such edges, which are left out. */
    readonly faces: ReadonlySet<number>;
}

/** @internal */
export const NO_HAIRS: StepHairs = { vertices: new Map(), edges: new Map(), faces: new Set() };

/**
 * The hair edges and the faces of no area of the faces `faces` of one body.
 * @internal
 */
export function hairsOf(g: StepGeometry, faces: readonly StepValue[]): StepHairs {
    const vertices = hairVertices(g, faces);
    const edges = new Map<number, { edge: number; turned: boolean }>(), flat = new Set<number>();
    /** The edge `id` is one with, through every face of no area beside it. */
    const root = (id: number): { edge: number; turned: boolean } => {
        let at = { edge: id, turned: false };
        for (let next = edges.get(at.edge); next; next = edges.get(at.edge)) at = { edge: next.edge, turned: at.turned !== next.turned };
        return at;
    };
    for (const fv of faces) {
        const id = refId(fv), pair = id === null ? null : straightPair(g, fv, vertices);
        if (id === null || !pair) continue;
        const a = root(pair.edges[0]), b = root(pair.edges[1]);
        if (a.edge === b.edge) continue;
        edges.set(b.edge, { edge: a.edge, turned: (a.turned !== b.turned) !== pair.turned });
        flat.add(id);
    }
    return { vertices, edges: new Map([...edges.keys()].map((x) => [x, root(x)])), faces: flat };
}

/**
 * {@link hairsOf} for all of a shell's or body's faces, read together. One
 * of nothing but faces of no area keeps them (a splinter triangle of an STL
 * file, Thingi10K 388569), for the body's checks to judge: rule 34 reports
 * such a face, so the body is not built and its face is counted lost (an
 * STL fit then keeps the splinter's own triangles).
 * @internal
 */
export function hairsOfAll(g: StepGeometry, faces: readonly StepValue[]): StepHairs {
    const hairs = hairsOf(g, faces);
    return hairs.faces.size < faces.length ? hairs : { ...NO_HAIRS, vertices: hairs.vertices };
}

/** The two straight edges a face of one loop runs along between the same two vertices, `turned` when they are written opposite ways; `null` for any other face. */
function straightPair(g: StepGeometry, fv: StepValue, vertices: ReadonlyMap<number, number>): { edges: [number, number]; turned: boolean } | null {
    const bounds = listOf(g.entity(fv, 'face').args[1]);
    if (bounds.length !== 1) return null;
    const loop = g.entity(g.entity(bounds[0], 'bound').args[1], 'loop');
    if (loop.type !== 'EDGE_LOOP') return null;
    const uses = listOf(loop.args[1]);
    if (uses.length !== 2) return null;
    const [p, q] = uses.map((oe) => {
        const e = g.entity(g.entity(oe, 'ORIENTED_EDGE').args[3], 'EDGE_CURVE');
        const ends = [refId(e.args[1]), refId(e.args[2])].map((x) => (x === null ? null : vertices.get(x) ?? x));
        return { id: e.id, ends, straight: e.type === 'EDGE_CURVE' && ends[0] !== null && ends[1] !== null && ends[0] !== ends[1] && g.entity(e.args[3], 'curve').type === 'LINE' };
    });
    if (!p.straight || !q.straight || p.id === q.id) return null;
    const turned = p.ends[0] === q.ends[1] && p.ends[1] === q.ends[0];
    return turned || (p.ends[0] === q.ends[0] && p.ends[1] === q.ends[1]) ? { edges: [p.id, q.id], turned } : null;
}

/**
 * Each vertex entity of a hair edge of the faces `faces`, by the vertex it
 * is one with (the first of them read); others are not in the map.
 */
function hairVertices(g: StepGeometry, faces: readonly StepValue[]): Map<number, number> {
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
