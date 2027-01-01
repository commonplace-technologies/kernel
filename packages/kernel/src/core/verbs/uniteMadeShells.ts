/**
 * The closed shells one step built, united into the solid they stand for.
 *
 * A sweep past an arc turn tighter than its profile is built in pieces,
 * each a closed shell (`SweepTightTurn.ts`): a prism for each straight
 * run, and each tight turn the profile revolved across the turn's axis,
 * one shell for each side of it. A revolve across its axis through more
 * than half a turn is two such shells. The pieces overlap where part of
 * the profile turns backward, so each was valid and the solid read right
 * only through the compositor; its volume summed the shells and counted
 * the overlap twice.
 *
 * {@link uniteMadeShells} unites them with the exact Boolean engine
 * (ADR-118), one shell at a time in the order the step built them, each
 * next one a shell whose box meets what is united so far, and puts the
 * union in their place. Where the engine refuses, nothing is changed and
 * the caller refuses the step: an answer that is not exact is not given
 * (no BSP fallback here).
 * @internal
 */
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { withCurveGridsInPlace } from '../half-edge/CurveGridShare';
import { meshUnionOfParts, shellAabb, solidShellsKeepingIds } from '../half-edge/DisjointShells';
import { aabbOverlap, type AABB } from '../half-edge/VolumeClassifier';
import { meshDifference, meshIntersection, meshUnion, type BooleanResult } from '../bsp/MeshBoolean';
import type { CornerFill } from '../half-edge/SweepShortRuns';

/**
 * What {@link uniteMadeShells} did.
 * @internal
 */
export type UniteMadeShellsResult =
    | { readonly ok: true; readonly faces: readonly Face[] }
    | { readonly ok: false; readonly detail: string };

/** Every vertex, half-edge and face id of `faces`' shell. */
function shellEntityIds(mesh: HalfEdgeMesh, faces: readonly Face[]): Set<string> {
    const ids = new Set<string>();
    for (const f of faces) {
        ids.add(f.id);
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            ids.add(h.id);
            ids.add(h.vertex.id);
            if (h.twin) { ids.add(h.twin.id); ids.add(h.twin.vertex.id); }
        }
    }
    return ids;
}

/** The box of all of `mesh`'s vertices, or `null` when it has none. */
function meshAabb(mesh: HalfEdgeMesh): AABB | null {
    let box: AABB | null = null;
    for (const v of mesh.vertices.values()) {
        box = box ? { min: box.min.min(v.position), max: box.max.max(v.position) } : { min: v.position.clone(), max: v.position.clone() };
    }
    return box;
}

/** `a` grown to hold `b`. */
function grown(a: AABB, b: AABB): AABB {
    return { min: a.min.clone().min(b.min), max: a.max.clone().max(b.max) };
}

/**
 * Unite `shells` (each the faces of one closed shell of `mesh`, in the
 * order the step built them) into one solid, exactly, in `mesh`; the
 * faces of the union, or why not (the mesh then unchanged). The shells'
 * entities are replaced by the union's. Each of `fills` (a sweep along
 * a run too short to miter, `SweepShortRuns.ts`) names one of the shells,
 * a run carried past a corner, cut to what it shares with the fill's solid
 * before the union. Needs the exact engine loaded
 * (`loadExactBooleanEngine`).
 * @internal
 */
export function uniteMadeShells(mesh: HalfEdgeMesh, shells: readonly (readonly Face[])[], fills: readonly CornerFill[] = []): UniteMadeShellsResult {
    if (shells.length < 2) return { ok: true, faces: shells.flat() };
    const idSets = shells.map((s) => new Set(s.map((f) => f.id)));
    const parts = solidShellsKeepingIds(mesh, idSets);
    // A shell with no box (no faces) meets every box.
    const boxes = idSets.map((ids) => shellAabb(mesh, ids));
    for (const fill of fills) {
        const e = idSets.findIndex((s) => [...s].some((id) => fill.extension.has(id)));
        if (e < 0) return { ok: false, detail: 'a run carried past a corner is not a closed shell the sweep made' };
        const r = meshIntersection(parts[e], fill.cut, { exactFirst: true, exactOnly: true, refitCurvedFaces: true });
        if (!r.ok) return { ok: false, detail: r.detail };
        parts[e] = r.mesh;
        boxes[e] = meshAabb(r.mesh);
    }
    const meets = (a: AABB | null, b: AABB | null) => !a || !b || aabbOverlap(a, b);

    // In the order built, each next part the first whose box meets the
    // union's and that touches it (the engine answers `disjoint` for one
    // that does not); parts that touch none stay shells of their own.
    let left = parts.map((_, i) => i).slice(1);
    let acc = parts[0];
    let box = boxes[0];
    while (left.length > 0) {
        let joined = -1;
        for (const i of left) {
            if (!meets(box, boxes[i])) continue;
            const r = meshUnion(acc, parts[i], { exactFirst: true, exactOnly: true, refitCurvedFaces: true });
            if (!r.ok && r.reason === 'disjoint') continue;
            if (!r.ok) return { ok: false, detail: r.detail };
            acc = r.mesh;
            joined = i;
            break;
        }
        if (joined < 0) {
            acc = meshUnionOfParts(acc, left.map((i) => parts[i]));
            break;
        }
        box = box && boxes[joined] ? grown(box, boxes[joined]!) : null;
        left = left.filter((i) => i !== joined);
    }

    return replaceShells(mesh, shells, acc);
}

/**
 * Combine `shells` (each the faces of one closed shell of `mesh`) by
 * `nesting` (`RevolveNesting.ts`): on each side, outermost first, a shell
 * at an even depth is added and one at an odd depth taken away; the two
 * sides' solids are then united. Exactly, in `mesh`; the faces of the
 * result, or why not (the mesh then unchanged). Needs the exact engine
 * loaded (`loadExactBooleanEngine`).
 * @internal
 */
export function combineNestedShells(
    mesh: HalfEdgeMesh, shells: readonly (readonly Face[])[], nesting: readonly { side: number; depth: number }[],
): UniteMadeShellsResult {
    const parts = solidShellsKeepingIds(mesh, shells.map((s) => new Set(s.map((f) => f.id))));
    const exact = { exactFirst: true, exactOnly: true, refitCurvedFaces: true } as const;
    const sides: HalfEdgeMesh[] = [];
    for (const side of [1, -1]) {
        const order = nesting.map((n, i) => ({ ...n, i })).filter((n) => n.side === side).sort((a, b) => a.depth - b.depth);
        let acc: HalfEdgeMesh | null = null;
        for (const { depth, i } of order) {
            if (!acc) { acc = parts[i]; continue; }
            const r: BooleanResult = depth % 2 === 0 ? meshUnion(acc, parts[i], exact) : meshDifference(acc, parts[i], exact);
            if (r.ok) acc = r.mesh;
            else if (r.reason === 'disjoint' && depth % 2 === 0) acc = meshUnionOfParts(acc, [parts[i]]);
            else return { ok: false, detail: r.detail };
        }
        if (acc) sides.push(acc);
    }
    if (sides.length === 0) return { ok: true, faces: [] };
    let acc = sides[0];
    if (sides.length > 1) {
        const r = meshUnion(sides[0], sides[1], exact);
        if (r.ok) acc = r.mesh;
        else if (r.reason === 'disjoint') acc = meshUnionOfParts(sides[0], [sides[1]]);
        else return { ok: false, detail: r.detail };
    }
    return replaceShells(mesh, shells, acc);
}

/** `shells`' entities in `mesh` replaced by `acc`'s; the faces put in. */
function replaceShells(mesh: HalfEdgeMesh, shells: readonly (readonly Face[])[], acc: HalfEdgeMesh): UniteMadeShellsResult {
    // The shells' entities replaced by the union's (ids kept where the
    // engine kept them; its new ones are fresh).
    const gone = new Set<string>();
    for (const s of shells) for (const id of shellEntityIds(mesh, s)) gone.add(id);
    // Each payload's shared surfaces put back first: the records of two payloads are joined.
    const json = withCurveGridsInPlace(mesh.toJSON() as { vertices: { id: string }[]; halfEdges: { id: string }[]; faces: { id: string }[] } & Record<string, unknown>);
    const fresh = withCurveGridsInPlace(acc.toJSON() as typeof json);
    json.vertices = json.vertices.filter((v) => !gone.has(v.id)).concat(fresh.vertices);
    json.halfEdges = json.halfEdges.filter((h) => !gone.has(h.id)).concat(fresh.halfEdges);
    json.faces = json.faces.filter((f) => !gone.has(f.id)).concat(fresh.faces);
    mesh.fromJSON(json);
    const ids = new Set(fresh.faces.map((f) => f.id));
    return { ok: true, faces: [...mesh.faces.values()].filter((f) => ids.has(f.id)) };
}
