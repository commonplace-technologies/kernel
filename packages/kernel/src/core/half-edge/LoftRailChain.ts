/**
 * ADR-027 L4 — guide rails as the Loft reads them off the mesh: the chain
 * of loose edges a picked edge is on, the rails a selection names, and
 * the rails as `loftAlongRails` takes them. Moved here from
 * a host tool, which re-exports them; the
 * Loft tool and the core Loft verb share them.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { LoftRailRefusal, type LoftRailInput, type LoftRailRefusalCode } from './LoftRails';
import { railPieceOf } from './LoftRailMath';

/** Is `h` a loose edge (no face on either side)? */
function isWire(h: HalfEdge): boolean {
    return h.face === null && !!h.twin && h.twin.face === null;
}

/** The loose edges leaving each vertex. */
function wiresByOrigin(mesh: HalfEdgeMesh): Map<Vertex, HalfEdge[]> {
    const out = new Map<Vertex, HalfEdge[]>();
    for (const h of mesh.halfEdges.values()) {
        if (!isWire(h)) continue;
        const o = h.twin!.vertex;
        const list = out.get(o);
        if (list) list.push(h); else out.set(o, [h]);
    }
    return out;
}

/**
 * ADR-027 L4 — the guide rail through the loose edge `edge`: the chain of
 * loose edges it is on, followed through every vertex where exactly two
 * meet, oriented from a corner of the first profile (`first`) to a corner
 * of the last (`last`). The chain passes the profiles between at their
 * corners (the kernel checks which). A refusal code when it is not one.
 * @internal
 */
export function loftRailChain(
    mesh: HalfEdgeMesh,
    edge: HalfEdge,
    first: ReadonlySet<Vertex>,
    last: ReadonlySet<Vertex>,
    wires: Map<Vertex, HalfEdge[]> = wiresByOrigin(mesh),
): HalfEdge[] | LoftRailRefusalCode {
    if (!isWire(edge)) return 'rail-not-a-wire';
    const stop = (v: Vertex) => first.has(v) || last.has(v);
    const walk = (h: HalfEdge): HalfEdge[] => {
        const out = [h];
        let cur = h;
        while (!stop(cur.vertex) && out.length <= mesh.halfEdges.size) {
            const next = (wires.get(cur.vertex) ?? []).filter((x) => x !== cur.twin);
            if (next.length !== 1) break;
            cur = next[0];
            out.push(cur);
        }
        return out;
    };
    const ahead = walk(edge);
    const behind = walk(edge.twin!).slice(1).reverse().map((h) => h.twin!);
    let chain = [...behind, ...ahead];
    const origin = (hs: HalfEdge[]) => hs[0].twin!.vertex;
    const end = (hs: HalfEdge[]) => hs[hs.length - 1].vertex;
    if (!first.has(origin(chain))) chain = chain.reverse().map((h) => h.twin!);
    return first.has(origin(chain)) && last.has(end(chain)) ? chain : 'rail-misses-profile';
}

/**
 * ADR-027 L4 — every guide rail that could be picked between `source`
 * and the last profile `last`: the loose-edge chains from one's corners
 * to the other's.
 * @internal
 */
export function loftRailCandidates(mesh: HalfEdgeMesh, source: Face, last: Face): HalfEdge[][] {
    const first = new Set(mesh.getFaceVertices(source));
    const lastSet = new Set(mesh.getFaceVertices(last));
    const wires = wiresByOrigin(mesh);
    const out: HalfEdge[][] = [];
    for (const v of first) {
        for (const h of wires.get(v) ?? []) {
            const chain = loftRailChain(mesh, h, first, lastSet, wires);
            if (typeof chain !== 'string') out.push(chain);
        }
    }
    return out;
}

/**
 * ADR-027 L4 — the guide rails in a selection: each selected loose edge's
 * chain ({@link loftRailChain}), each once; the first refusal when one is
 * not a rail. Edges of faces are ignored (a face selected with its own
 * boundary, the double-click selection).
 * @internal
 */
export function loftRailsInSelection(
    mesh: HalfEdgeMesh,
    selection: ReadonlySet<string>,
    source: Face,
    last: Face,
): HalfEdge[][] | LoftRailRefusalCode {
    const first = new Set(mesh.getFaceVertices(source));
    const lastSet = new Set(mesh.getFaceVertices(last));
    const wires = wiresByOrigin(mesh);
    const seen = new Set<HalfEdge>();
    const out: HalfEdge[][] = [];
    for (const id of selection) {
        const h = mesh.halfEdges.get(id);
        if (!h || !isWire(h) || seen.has(h)) continue;
        const chain = loftRailChain(mesh, h, first, lastSet, wires);
        if (typeof chain === 'string') return chain;
        for (const x of chain) { seen.add(x); seen.add(x.twin!); }
        out.push(chain);
    }
    return out;
}

/**
 * The rails as the kernel takes them, read off the live mesh, and what
 * to delete once they are read (their edges, and the vertices along them
 * that are no profile's corner). Throws {@link LoftRailRefusal} for an
 * edge kind a rail cannot be.
 * @internal
 */
export function loftRailInputs(
    mesh: HalfEdgeMesh,
    sourceFace: Face,
    chains: readonly (readonly string[])[],
    profileVertexIds: ReadonlySet<string>,
): { inputs: LoftRailInput[]; consume: Set<string> } {
    const corners = mesh.getFaceVertices(sourceFace);
    const consume = new Set<string>();
    const inputs = chains.map((ids) => {
        const hes = ids.map((id) => mesh.halfEdges.get(id));
        if (hes.some((h) => !h?.twin)) throw new LoftRailRefusal('rail-misses-profile');
        const pieces = hes.map((h) => {
            const piece = railPieceOf(h!.curve, h!.twin!.vertex.position.clone(), h!.vertex.position.clone());
            if (!piece) throw new LoftRailRefusal('rail-curve-kind');
            consume.add(h!.id);
            consume.add(h!.twin!.id);
            if (!profileVertexIds.has(h!.vertex.id)) consume.add(h!.vertex.id);
            return piece;
        });
        return { corner: corners.indexOf(hes[0]!.twin!.vertex), pieces };
    });
    return { inputs, consume };
}
