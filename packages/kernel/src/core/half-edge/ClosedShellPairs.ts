/**
 * When the last side of a solid is drawn, the solid's own two faces on
 * each edge share a use of it and all face out, as they do when the solid
 * is drawn before the sheets that stand on it. A shell is found by `twin`
 * walks (`findSolidShells`): with a sheet folded onto one of its faces
 * instead, a closed box was not one, and a sheet passing through the box at
 * that edge joined its inside to its outside (validator rule 30). The walls
 * drawn first take their winding from the sheet beside them, so they can
 * face opposite ways until the box closes.
 *
 * On an edge with sheets on one side of the solid, inside or outside, the
 * pairs change and every face stays on the edge. With one on each side no
 * pairing keeps the solid's faces next to each other
 * (`RadialEdgeOps.opensAClosedShell`; decision 2026-10-24): the sheets go on
 * an edge of their own at the same place, which is what they get when they
 * are drawn after the solid. So do sheets that run from an edge into the
 * solid and out through one of its faces, with no line where they cross
 * it: joined, they would open the solid's inside to its outside.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { findSolidShells, shellAabb } from './DisjointShells';
import { computeFaceFlux } from './FaceArea';
import { hasRails } from './FaceSurface';
import { claimHalfEdges, setLoopRoot, threadLoops } from './LinkSplice';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { partsToCount } from './ComplexParts';
import { turnedOverByValue } from './MeshReverse';
import { pairUsesAgain, type UsePairing } from './RadialPairing';
import { captureStoredRing, edgeStoresRadialRing, facesAroundEdge, radialEdgeOpsOrNull } from './RadialRingCore';
import { recordSheetAttachments } from './SheetOnSharedEdge';

/** One edge of a shell: its ends, its face-bearing halves in radial order, and which of them are the shell's two. */
interface ShellEdge {
    a: Vertex;
    b: Vertex;
    ring: HalfEdge[];
    own: [HalfEdge, HalfEdge];
}

/** What an edge of the shell becomes: the shell's pair, and the other faces' pairing. */
interface EdgePlan extends ShellEdge {
    pair: [HalfEdge, HalfEdge];
    rest: UsePairing | null;
    drop: HalfEdge[];
    /** Whether the others go on an edge of their own. */
    apart: boolean;
}

/**
 * Make a solid of a shell that one of `drawn` closes, where it is not one:
 * its two faces on each edge paired, and all of them facing out (a shell
 * already paired inside another solid is left as it is). Changes
 * nothing unless one of `drawn` is in such a shell, an edge near it has
 * more than one use, and each edge of the shell has exactly two of its
 * faces.
 * @internal
 */
export function pairClosedShell(mesh: HalfEdgeMesh, drawn: Iterable<Face>): void {
    if (!radialEdgeOpsOrNull()) return;
    for (const f of drawn) {
        if (mesh.faces.get(f.id) !== f) continue;
        const shell = shellAround(mesh, f);
        if (!shell) continue;
        const edges = edgesOf(mesh, shell);
        const turn = edges && facingIn(mesh, shell, edges);
        if (!turn) continue;
        if (isPaired(mesh, shell)) {
            if (turn.size > 0 && isWithinASolid(mesh, shell)) continue;
            const open = partsToCount(mesh, [edges[0].own[0]]).length > 0;
            if (turn.size > 0 || open) settleShell(mesh, edges, turn, open);
        } else settleShell(mesh, edges, turn);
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

/** Whether the two faces of `shell` on every edge share a use already. */
function isPaired(mesh: HalfEdgeMesh, shell: ReadonlySet<Face>): boolean {
    return [...shell].every((f) => mesh.getFaceHalfEdges(f, 'all').every((h) => h.twin?.face && shell.has(h.twin.face)));
}

/** Whether another solid's box holds all of `shell`: it can be the wall of a void in it, which faces in. */
function isWithinASolid(mesh: HalfEdgeMesh, shell: ReadonlySet<Face>): boolean {
    const own = new Set([...shell].map((f) => f.id));
    const box = shellAabb(mesh, own);
    if (!box) return true;
    return findSolidShells(mesh).solids.some((ids) => {
        if ([...ids].some((id) => own.has(id))) return false;
        const around = shellAabb(mesh, ids);
        return !!around && (['x', 'y', 'z'] as const).every((k) => around.min[k] <= box.min[k] && around.max[k] >= box.max[k]);
    });
}

/** The edges of `shell`, or `null` when one of them cannot be read (a circle, an edge a face is on twice). */
function edgesOf(mesh: HalfEdgeMesh, shell: ReadonlySet<Face>): ShellEdge[] | null {
    const out: ShellEdge[] = [];
    const seen = new Set<HalfEdge>();
    for (const f of shell) {
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            if (seen.has(h)) continue;
            const ring = captureStoredRing(h)?.members ?? [h, h.twin!];
            const own = ring.filter((m) => m.face && shell.has(m.face));
            if (own.length !== 2 || own[0].face === own[1].face || ring.some((m) => !m.face || !m.twin) || h.vertex === h.twin!.vertex) return null;
            for (const m of own) seen.add(m);
            out.push({ a: h.twin!.vertex, b: h.vertex, ring, own: [own[0], own[1]] });
        }
    }
    return out;
}

/** The faces of `shell` to turn over for all of them to face out, or `null` when no choice does it. */
function facingIn(mesh: HalfEdgeMesh, shell: ReadonlySet<Face>, edges: readonly ShellEdge[]): Set<Face> | null {
    const beside = new Map<Face, { face: Face; agrees: boolean }[]>([...shell].map((f) => [f, []]));
    for (const { own: [m, n] } of edges) {
        const agrees = m.vertex !== n.vertex;
        beside.get(m.face!)!.push({ face: n.face!, agrees });
        beside.get(n.face!)!.push({ face: m.face!, agrees });
    }
    const [first] = shell;
    const turned = new Map([[first, false]]);
    for (const [f, t] of turned) {
        for (const { face, agrees } of beside.get(f)!) {
            const want = agrees ? t : !t;
            if (!turned.has(face)) turned.set(face, want);
            else if (turned.get(face) !== want) return null;
        }
    }
    // (By each face's own shape: fans of triangles read a twisted face by
    // one diagonal, which can leave the shell no volume at all.)
    const from = first.outerLoop!.vertex.position;
    let volume = 0;
    for (const f of shell) volume += (turned.get(f) ? -1 : 1) * computeFaceFlux(mesh, f, from);
    return new Set([...shell].filter((f) => turned.get(f) !== volume < 0));
}

/** The loops of `f`, the outer one first. */
function loopsOf(mesh: HalfEdgeMesh, f: Face): HalfEdge[][] {
    return [f.outerLoop!, ...f.innerLoops].map((_, i) => mesh.getFaceHalfEdges(f, i === 0 ? 'outer' : i - 1));
}

/** Pair the shell's faces on each of `edges`, those of `turn` turned over, and the other faces there among themselves (`apart`: on edges of their own). */
function settleShell(mesh: HalfEdgeMesh, edges: readonly ShellEdge[], turn: ReadonlySet<Face>, apart = false): void {
    const ops = radialEdgeOpsOrNull()!;
    // The half each turned face runs along in place of the one it leaves.
    const taken = new Map<HalfEdge, HalfEdge>();
    const plans = edges.map((e) => planEdge(mesh, e, turn, taken)).map((p) => ({ ...p, apart: p.apart || (apart && p.rest !== null) }));
    // (All read before one is written: two turned faces can trade halves.)
    const turned = [...turn].map((f) => ({ f, loops: loopsOf(mesh, f) }));
    for (const { loops } of turned) claimHalfEdges(loops.flat(), null);
    for (const { f, loops } of turned) {
        const next = loops.map((loop) => loop.map((h) => taken.get(h)!).reverse());
        threadLoops(next, f);
        next.forEach((loop, i) => setLoopRoot(f, i, loop[0]));
        f.surface = turnedOver(f.surface, taken);
        invalidateFaceSimpleCache(mesh, f);
    }
    const corners = new Set<Vertex>();
    const sheets = new Set<Face>();
    for (const { a, b, ring, own, pair, rest, drop, apart } of plans) {
        corners.add(a).add(b);
        const members = ring.map((m) => (own.includes(m) ? taken.get(m) ?? m : m));
        if (rest && !apart) {
            ops.pairAs(mesh, members, { ...rest, pairs: [pair, ...rest.pairs] }, []);
            continue;
        }
        ops.pairAs(mesh, pair, { pairs: [pair], alone: [], drop }, []);
        if (!rest) continue;
        const others = members.filter((m) => !pair.includes(m));
        ops.pairAs(mesh, others, rest, []);
        for (const m of others) sheets.add(m.face!);
    }
    for (const v of corners) ops.refanByFaces(mesh, v, plans.flatMap((p) => p.pair));
    for (const f of sheets) recordSheetAttachments(mesh, f);
}

/** `s` for a face turned over: its rails or rulings on the halves the face runs along now (`taken`). */
function turnedOver(s: Face['surface'], taken: ReadonlyMap<HalfEdge, HalfEdge>): Face['surface'] {
    const now = (h: HalfEdge): HalfEdge => taken.get(h) ?? h;
    if (hasRails(s)) return { ...s, railA: now(s.railA), railB: now(s.railB) };
    if (s.kind === 'ruled-chain') return { ...s, rulingA: now(s.rulingA), rulingB: now(s.rulingB) };
    return turnedOverByValue(s);
}

/** How the faces on one edge pair, with those of `turn` moved to a half that runs the other way (noted in `taken`). */
function planEdge(mesh: HalfEdgeMesh, edge: ShellEdge, turn: ReadonlySet<Face>, taken: Map<HalfEdge, HalfEdge>): EdgePlan {
    const { a, b, ring, own } = edge;
    const runsAB = (h: HalfEdge): boolean => h.vertex === b;
    const others = ring.filter((m) => !own.includes(m));
    const stay = new Set([...others, ...own.filter((m) => !turn.has(m.face!))]);
    const free = [...new Set(ring.flatMap((m) => [m, m.twin!]))].filter((h) => !stay.has(h));
    const more = (): void => {
        const { h1, h2 } = mesh.createHalfEdgePair(a, b, ring[0].curve);
        free.push(h1, h2);
    };
    const pair = own.map((m) => {
        if (!turn.has(m.face!)) return m;
        const other = (h: HalfEdge): boolean => runsAB(h) !== runsAB(m);
        if (!free.some(other)) more();
        const [h] = free.splice(free.findIndex(other), 1);
        taken.set(m, h);
        return h;
    }) as [HalfEdge, HalfEdge];
    if (others.length === 0) return { ...edge, pair, rest: null, drop: free, apart: false };
    let rest = pairOthers(others, free, runsAB);
    for (let k = 0; !rest && k < others.length; k++) {
        more();
        rest = pairOthers(others, free, runsAB);
    }
    const beside = (x: HalfEdge, y: HalfEdge): boolean => {
        const d = Math.abs(ring.indexOf(x) - ring.indexOf(y));
        return d === 1 || d === ring.length - 1;
    };
    return { ...edge, pair, rest, drop: [], apart: !beside(...own) || !rest!.pairs.every(([x, y]) => beside(x, y)) };
}

function pairOthers(others: readonly HalfEdge[], free: readonly HalfEdge[], runsAB: (h: HalfEdge) => boolean): UsePairing | null {
    if (others.length > 1) return pairUsesAgain(others, free, runsAB);
    const [m] = others;
    const f = free.find((x) => x === m.twin) ?? free.find((x) => runsAB(x) !== runsAB(m));
    return f ? { pairs: [], alone: [[m, f]], drop: free.filter((x) => x !== f) } : null;
}
