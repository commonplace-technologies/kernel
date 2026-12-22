/**
 * Two faces of a B-rep shell that lie on each other and enclose nothing.
 *
 * A file can state, among a solid's faces, a pair that bound only each
 * other: every edge of each is an edge of the other and of no third face,
 * and the two coincide (ABC 00062345's Keel: a flat face and a NURBS face
 * on it, a strip 3e-5 mm wide and 5 mm long). The pair is a shell of its
 * own with no inside, and the validator refuses it (rule 36, coincident
 * faces in one shell); before this the shell came in as facets, which
 * folded onto each other there, and the part was refused.
 *
 * {@link emptyFacePairs} finds the pairs the validator names as
 * coincident (rule 36, and rule 20 for a flat pair folded across its
 * edges) that are such shells; {@link withoutFaces} is the spec
 * without them and without the edges only they used.
 * @internal
 */
import { buildBrepShell, isBrepShellRefusal, type BrepShellBuilt, type BrepShellSpec } from '../../half-edge/BrepShellBuilder';
import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { validateMesh } from '../../half-edge/MeshValidator';
import { importShellMeasure } from './importShellMeasure';

/**
 * The faces (by their index in `spec`) of the coincident pairs `errors`
 * name, given each built face's id as `ids[i]`, that bound only each
 * other; `null` when an error is anything else, so the shell is refused as
 * before.
 * @internal
 */
export function emptyFacePairs(spec: BrepShellSpec, ids: readonly string[], errors: readonly string[]): Set<number> | null {
    if (!errors.length) return null;
    const index = new Map(ids.map((id, i) => [id, i]));
    const usersOf = new Map<number, Set<number>>();
    spec.faces.forEach((f, i) => {
        for (const loop of f.loops) for (const u of loop) {
            const s = usersOf.get(u.edge) ?? new Set<number>();
            s.add(i);
            usersOf.set(u.edge, s);
        }
    });
    const edgesOf = (i: number) => new Set(spec.faces[i].loops.flatMap((l) => l.map((u) => u.edge)));
    // Each pair is named by rule 36 (coincident in one shell); a flat pair is also named by rule 20 (folded flat across an edge).
    const pairOf = (e: string): [number | undefined, number | undefined] | null => {
        const m = /^Faces (\S+) and (\S+): (?:\[rule36\] coincident in one shell|coplanar across half-edge \S+ but wound in opposite directions)/.exec(e);
        return m ? [index.get(m[1]), index.get(m[2])] : null;
    };
    const coincident = errors.filter((e) => e.includes('[rule36]')).map(pairOf);
    const out = new Set<number>();
    for (const pair of coincident) {
        const [a, b] = pair ?? [];
        if (a === undefined || b === undefined) return null;
        const [ea, eb] = [edgesOf(a), edgesOf(b)];
        const only = (es: Set<number>) => [...es].every((x) => { const s = usersOf.get(x)!; return s.size === 2 && s.has(a) && s.has(b); });
        if (ea.size !== eb.size || !only(ea) || !only(eb)) return null;
        out.add(a);
        out.add(b);
    }
    // Every error must name such a pair.
    for (const e of errors) {
        const [a, b] = pairOf(e) ?? [];
        if (a === undefined || b === undefined || !out.has(a) || !out.has(b) || !coincident.some((p) => p && p.includes(a) && p.includes(b))) return null;
    }
    return out;
}

/**
 * `spec` without the faces `drop` names and the edges only they used,
 * the other edges renumbered.
 * @internal
 */
export function withoutFaces(spec: BrepShellSpec, drop: ReadonlySet<number>): BrepShellSpec {
    const faces = spec.faces.filter((_, i) => !drop.has(i));
    const used = new Set(faces.flatMap((f) => f.loops.flatMap((l) => l.map((u) => u.edge))));
    const renumber = new Map<number, number>();
    const edges = spec.edges.filter((_, i) => used.has(i));
    spec.edges.forEach((_, i) => { if (used.has(i)) renumber.set(i, renumber.size); });
    return {
        ...spec,
        edges,
        faces: faces.map((f) => ({ ...f, loops: f.loops.map((l) => l.map((u) => ({ ...u, edge: renumber.get(u.edge)! }))) })),
    };
}

/**
 * A shell's spec built alone: refused, closed inside out, or built with
 * the validator's errors (rule 24 on), which name the pairs.
 * @internal
 */
export function attemptShell(spec: BrepShellSpec): 'refused' | 'inside-out' | { mesh: HalfEdgeMesh; r: BrepShellBuilt; errors: string[] } {
    const mesh = new HalfEdgeMesh(), r = buildBrepShell(mesh, spec);
    if (isBrepShellRefusal(r)) return 'refused';
    if (r.closed && importShellMeasure(mesh).volume < 0) return 'inside-out';
    return { mesh, r, errors: validateMesh(mesh, undefined, { expectClosed: r.closed, checkPlanarFlatness: true }) };
}
