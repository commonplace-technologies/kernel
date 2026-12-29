/**
 * When the last side of a solid is drawn, the solid's own two faces on
 * each edge share a use of it, as they do when the solid is drawn before
 * the sheets that stand on it. A shell is found by `twin` walks
 * (`findSolidShells`): with a sheet folded onto one of its faces instead,
 * a closed box was not one, and a sheet passing through the box at that
 * edge joined its inside to its outside (validator rule 30).
 *
 * On an edge with a sheet on one side, inside or outside, the pairs change
 * and every face stays on the edge. With one on each side no pairing keeps
 * the solid's faces next to each other (`RadialEdgeOps.opensAClosedShell`;
 * decision 2026-10-24): the sheets go on an edge of their own at the same
 * place, which is what they get when they are drawn after the solid.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { pairUsesAgain, type UsePairing } from './RadialPairing';
import { captureStoredRing, edgeStoresRadialRing, facesAroundEdge, radialEdgeOpsOrNull } from './RadialRingCore';
import { recordSheetAttachments } from './SheetOnSharedEdge';

/**
 * Pair the faces of a shell that one of `drawn` closes with each other, on
 * every edge where they are not. Changes nothing unless one of `drawn` is
 * in such a shell, a line near it has more than one use, and each edge of
 * the shell has exactly two of its faces, both facing out or both in.
 * @internal
 */
export function pairClosedShell(mesh: HalfEdgeMesh, drawn: Iterable<Face>): void {
    const ops = radialEdgeOpsOrNull();
    if (!ops) return;
    for (const f of drawn) {
        if (mesh.faces.get(f.id) !== f) continue;
        const shell = shellAround(mesh, f);
        if (!shell) continue;
        const edges = unpaired(mesh, shell);
        if (edges.every((h) => runOpposite(ownOn(h, shell)))) for (const h of edges) pairOn(mesh, ops, h, shell);
    }
}

/**
 * The faces that meet `start` and each other along edges, those with a free
 * edge taken away until none has one: a closed shell, or `null` when `start`
 * is not in it or an edge has more than two of its faces.
 */
function shellAround(mesh: HalfEdgeMesh, start: Face): Set<Face> | null {
    const shell = new Set([start]);
    const around = new Map<HalfEdge, Face[]>();
    let stores = false;
    for (const f of shell) {
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            const faces = facesAroundEdge(h);
            stores ||= edgeStoresRadialRing(h);
            around.set(h, faces);
            for (const g of faces) shell.add(g);
        }
    }
    if (!stores) return null;
    const queue = [...shell];
    for (let f = queue.pop(); f; f = queue.pop()) {
        if (!shell.has(f)) continue;
        const beside = mesh.getFaceHalfEdges(f, 'all').map((h) => around.get(h)!.filter((g) => shell.has(g)));
        if (beside.every((faces) => faces.length > 1)) continue;
        if (f === start) return null;
        shell.delete(f);
        for (const faces of beside) for (const g of faces) queue.push(g);
    }
    // (The rest may hold other shells: only the part `start` is in.)
    const part = new Set([start]);
    for (const f of part) {
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            const faces = around.get(h)!.filter((g) => shell.has(g));
            if (faces.length !== 2) return null;
            for (const g of faces) part.add(g);
        }
    }
    return part;
}

/** One half of each edge of `shell` whose two faces of it are not each other's twins. */
function unpaired(mesh: HalfEdgeMesh, shell: ReadonlySet<Face>): HalfEdge[] {
    return [...shell].flatMap((f) => mesh.getFaceHalfEdges(f, 'all')).filter((h) => edgeStoresRadialRing(h) && !(h.twin?.face && shell.has(h.twin.face)));
}

/** The halves of the edge of `h` that bound a face of `shell`, in radial order. */
function ownOn(h: HalfEdge, shell: ReadonlySet<Face>): HalfEdge[] {
    return (captureStoredRing(h)?.members ?? []).filter((m) => m.face && shell.has(m.face));
}

/** Whether `own` is two halves that run opposite ways, as the two of one use do. */
function runOpposite(own: readonly HalfEdge[]): own is readonly [HalfEdge, HalfEdge] {
    return own.length === 2 && own[0].vertex === own[1].twin?.vertex && own[0].vertex !== own[1].vertex;
}

/** Pair the two faces of `shell` on the edge of `h`, and the others there among themselves. */
function pairOn(mesh: HalfEdgeMesh, ops: NonNullable<ReturnType<typeof radialEdgeOpsOrNull>>, h: HalfEdge, shell: ReadonlySet<Face>): void {
    if (mesh.halfEdges.get(h.id) !== h || !h.twin || (h.twin.face && shell.has(h.twin.face))) return;
    const ring = captureStoredRing(h)?.members ?? [];
    const own = ownOn(h, shell);
    const others = ring.filter((m) => !own.includes(m));
    if (!runOpposite(own) || others.length === 0 || ring.some((m) => !m.face || !m.twin)) return;
    const b = h.vertex, a = h.twin.vertex;
    const runsAB = (m: HalfEdge): boolean => m.vertex === b;
    const free = ring.map((m) => m.twin!).filter((t) => !t.face);
    const rest: UsePairing | null = others.length === 1
        ? aloneWith(others[0], free, runsAB)
        : pairUsesAgain(others, free, runsAB);
    if (!rest) return;
    const beside = (x: HalfEdge, y: HalfEdge): boolean => {
        const d = Math.abs(ring.indexOf(x) - ring.indexOf(y));
        return d === 1 || d === ring.length - 1;
    };
    const pair: [HalfEdge, HalfEdge] = [own[0], own[1]];
    if (beside(...pair) && rest.pairs.every(([x, y]) => beside(x, y))) {
        ops.pairAs(mesh, ring, { ...rest, pairs: [pair, ...rest.pairs] }, [a, b]);
        return;
    }
    const ends: Vertex[] = [a, b];
    ops.pairAs(mesh, own, { pairs: [pair], alone: [], drop: [] }, []);
    ops.pairAs(mesh, others, rest, ends);
    for (const f of new Set(others.map((m) => m.face!))) recordSheetAttachments(mesh, f);
}

function aloneWith(m: HalfEdge, free: readonly HalfEdge[], runsAB: (h: HalfEdge) => boolean): UsePairing | null {
    const f = free.find((x) => x === m.twin) ?? free.find((x) => runsAB(x) !== runsAB(m));
    return f ? { pairs: [], alone: [[m, f]], drop: free.filter((x) => x !== f) } : null;
}
