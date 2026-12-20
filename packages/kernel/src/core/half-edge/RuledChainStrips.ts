/**
 * ADR-100 amendment A5 — a twisted `ruled-chain` face as Boolean operand.
 *
 * Neither Boolean engine reads a `ruled-chain` face's surface: the exact
 * engine cuts faces by a rail pair by value, and a chain is a polyline
 * rail it has no form for; the BSP re-fit has none either. Between two
 * consecutive breakpoints of its chains, though, the surface is a
 * bilinear patch, which both read as a `ruled` quad. So the operand is
 * cut along the rulings through every breakpoint of either chain into
 * `ruled` quads first, each exactly its strip of the surface: a ruling
 * through a breakpoint of one chain lands on the other at the same
 * arc-length parameter, a vertex is put there (`splitEdge`, exact on a
 * straight edge), and the ruling is drawn (`makeFaceEdge`). The new
 * rulings are soft edges, as a fold's creases are (A4): the face reads as
 * one smooth surface.
 *
 * A vertex put on an edge splits the face across it as well: a flat face
 * stays flat, and a twisted quad becomes a `ruled-chain` face on its own
 * patch (`surfaceAfterSplit`) and is cut in its turn. A vertex that would
 * land on a neighboring chain's ruling (which would change that face's
 * surface) is not put: the operand is left as it was, and the engines
 * refuse it as before (`ruled-chain-unsupported`).
 * @internal
 */
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { chainPoint, isTwistedRuledChain } from './RuledChain';
import { TOLERANCES } from '../math/KernelTolerances';

/** Two chain parameters closer than this are one breakpoint (as `RuledChain` reads them). */
const SAME_PARAM = TOLERANCES.ruledChainBreakpoint;

/** A chain of a `ruled-chain` face: its vertices from `u = 0` to `u = 1`, and their arc-length parameters. */
interface Chain { vertices: Vertex[]; t: number[] }

function arcParams(vs: readonly Vertex[]): number[] {
    const t = [0];
    for (let i = 1; i < vs.length; i++) t.push(t[i - 1] + vs[i].position.distanceTo(vs[i - 1].position));
    const total = t[t.length - 1];
    return t.map((x) => x / total);
}

/** The two chains of a `ruled-chain` face, read as `RuledChain.railsOf` reads them; `null` when stale. */
function chainsOf(mesh: HalfEdgeMesh, face: Face): { a: Chain; b: Chain } | null {
    const s = face.surface;
    if (s.kind !== 'ruled-chain') return null;
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    const n = loop.length;
    const i = loop.indexOf(s.rulingA);
    const j = loop.indexOf(s.rulingB);
    if (i < 0 || j < 0) return null;
    const b: Vertex[] = [s.rulingA.vertex];
    for (let k = (i + 1) % n; k !== j; k = (k + 1) % n) b.push(loop[k].vertex);
    const aBack: Vertex[] = [s.rulingB.vertex];
    for (let k = (j + 1) % n; k !== i; k = (k + 1) % n) aBack.push(loop[k].vertex);
    const a = aBack.reverse();
    return { a: { vertices: a, t: arcParams(a) }, b: { vertices: b, t: arcParams(b) } };
}

/** The edge of `face` between consecutive chain vertices `p` and `q`. */
function edgeBetween(face: Face, p: Vertex, q: Vertex, mesh: HalfEdgeMesh): HalfEdge | null {
    return mesh.getFaceHalfEdges(face, 'outer').find((h) => (h.vertex === p && h.twin?.vertex === q) || (h.vertex === q && h.twin?.vertex === p)) ?? null;
}

/**
 * Put on `into` a vertex at the first interior breakpoint of `from` it
 * lacks: `'put'`, `'none'` when it lacks none, `'fail'` when it cannot be
 * put (it would split a ruling of a chain face across the edge).
 */
function matchBreakpoint(mesh: HalfEdgeMesh, face: Face, from: Chain, into: Chain): 'put' | 'none' | 'fail' {
    for (let k = 1; k + 1 < from.t.length; k++) {
        const u = from.t[k];
        if (into.t.some((x) => Math.abs(x - u) <= SAME_PARAM)) continue;
        const seg = into.t.findIndex((x, s) => s + 1 < into.t.length && u > x && u < into.t[s + 1]);
        if (seg < 0) return 'fail';
        const p = into.vertices[seg], q = into.vertices[seg + 1];
        const edge = edgeBetween(face, p, q, mesh);
        const other = edge?.twin?.face;
        if (!edge || (other && other.surface.kind === 'ruled-chain'
            && (other.surface.rulingA === edge.twin || other.surface.rulingB === edge.twin))) return 'fail';
        mesh.splitEdge(edge, chainPoint(into.vertices.map((v) => v.position), into.t, u));
        return 'put';
    }
    return 'none';
}

/**
 * Cut one twisted `ruled-chain` face into `ruled` quads along the rulings
 * through its chains' breakpoints. `false` when it cannot be.
 */
function cutIntoStrips(mesh: HalfEdgeMesh, face: Face): boolean {
    for (let guard = 0; guard < 4 * mesh.halfEdges.size; guard++) {
        const chains = chainsOf(mesh, face);
        if (!chains) return false;
        const { a, b } = chains;
        if (a.t.length === b.t.length && a.t.every((x, k) => Math.abs(x - b.t[k]) <= SAME_PARAM)) {
            // Matched: draw each interior ruling, a soft edge.
            const pairs = a.vertices.slice(1, -1).map((v, k) => [v, b.vertices[k + 1]] as const);
            for (const [p, q] of pairs) {
                const h = mesh.makeFaceEdge(p, q);
                h.isSoft = true;
                if (h.twin) h.twin.isSoft = true;
            }
            return true;
        }
        const step = matchBreakpoint(mesh, face, b, a);
        const next = step === 'none' ? matchBreakpoint(mesh, face, a, b) : step;
        if (next !== 'put') return false;
    }
    return false;
}

/**
 * A copy of `mesh` with every twisted `ruled-chain` face cut into `ruled`
 * quads along its rulings (see the module note), or `null` when `mesh`
 * has none or one cannot be cut (the caller keeps `mesh`).
 * @internal
 */
export function ruledChainStrips(mesh: HalfEdgeMesh): HalfEdgeMesh | null {
    if (![...mesh.faces.values()].some((f) => isTwistedRuledChain(mesh, f))) return null;
    const copy = new HalfEdgeMesh();
    copy.fromJSON(mesh.toJSON());
    for (let guard = 0; guard <= copy.faces.size; guard++) {
        const face = [...copy.faces.values()].find((f) => isTwistedRuledChain(copy, f));
        if (!face) return copy;
        if (!cutIntoStrips(copy, face)) return null;
    }
    return null;
}
