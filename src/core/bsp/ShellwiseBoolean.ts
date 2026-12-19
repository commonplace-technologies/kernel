/**
 * A difference or intersection taken one closed shell of A at a time, when
 * the exact engine refuses A whole. A union does not distribute so: it
 * joins A's overlapping shells and asks again, and failing that joins B to
 * each shell it reaches in turn (union is associative), keeping the rest
 * as they were (DeepCAD 0090-00903160, a push into prisms touching face to
 * face). Both distribute over A's shells:
 * `(S₁ ∪ S₂) − B = (S₁ − B) ∪ (S₂ − B)`, and the same for `∩`. The answers
 * are kept as separate shells, as A's were.
 *
 * What it is for: an operand made of several solids touching face to face
 * (a wall of material layers, or of panels set side by side, read from IFC:
 * example-project-location, wall-elemented-case). Where two of A's shells
 * lie on each other and B cuts across both, the seams on the shared face
 * come in twos on A's side and once on B's, and the pairing refuses
 * (`imprint:unpartnered`). Each shell alone meets B in the ordinary way.
 *
 * Shells of A that overlap stand for their union, as the BSP engine reads
 * them (IFC duplex-apartment: walls and slabs standing in each other, some
 * copied twice), so each group of overlapping shells is first joined into
 * one solid by exact unions.
 * @internal
 */
import { Box3, Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { findSolidShells, meshUnionOfParts, solidShellsKeepingIds } from '../half-edge/DisjointShells';
import { meshBoundingBox } from '../half-edge/MeshBoundingBox';
import type { BooleanOp } from './Recombine';
import type { exactBoolean } from './ExactBoolean';

/** The box of a mesh with its curved edges' bulge: a cylinder's vertices can all lie on one side of its axis. */
const boxOf = (m: HalfEdgeMesh): Box3 => {
    const bb = meshBoundingBox(m);
    return bb ? new Box3(new Vector3(bb.min.x, bb.min.y, bb.min.z), new Vector3(bb.max.x, bb.max.y, bb.max.z)) : new Box3();
};

/**
 * The answer for one shell: its mesh, `'none'` when nothing of it is kept,
 * or `null` when the engine refuses.
 */
function answer(s: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp, run: typeof exactBoolean): HalfEdgeMesh | 'none' | null {
    const r = run(s, b, op);
    if (r.kind === 'refused') return r.reason === 'empty-result' ? 'none' : null;
    return r.mesh.faces.size > 0 ? r.mesh : 'none';
}

/**
 * The shell-by-shell answer, or `null` when A has one shell, the exact
 * engine refuses some step, or a union's B reaches none of A's shells.
 * @internal
 */
export function exactShellByShell(a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp, run: typeof exactBoolean): HalfEdgeMesh | null {
    const { solids } = findSolidShells(a);
    if (solids.length < 2) return null;
    const own = solidShellsKeepingIds(a, solids);
    const ownBoxes = own.map(boxOf);
    // Groups of shells that share volume (touching is not sharing), by union-find.
    const root = own.map((_, i) => i);
    const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
    for (let i = 0; i < own.length; i++) {
        for (let j = i + 1; j < own.length; j++) {
            if (!ownBoxes[i].intersectsBox(ownBoxes[j])) continue;
            const r = answer(own[i], own[j], 'intersection', run);
            if (r === null) return null;
            if (r !== 'none') root[find(j)] = find(i);
        }
    }
    const groups = new Map<number, number[]>();
    for (let i = 0; i < own.length; i++) groups.set(find(i), [...(groups.get(find(i)) ?? []), i]);
    // Each group joined into one solid by exact unions: shells that overlap stand for their union.
    const shells: HalfEdgeMesh[] = [];
    for (const members of groups.values()) {
        let joined = own[members[0]];
        for (const k of members.slice(1)) {
            const r = run(joined, own[k], 'union');
            if (r.kind === 'refused') return null;
            joined = r.mesh;
        }
        shells.push(joined);
    }
    // A union reads A's overlapping shells as their union too: asked again of the joined shells.
    if (op === 'union') {
        if (shells.length < own.length) {
            const r = run(meshUnionOfParts(shells[0], shells.slice(1)), b, 'union');
            if (r.kind !== 'refused') return r.mesh;
        }
        // Union is associative: B joined to each shell it reaches, one at a time; the rest kept as they were.
        let joined = b;
        const rest: HalfEdgeMesh[] = [];
        for (const s of shells) {
            if (!boxOf(s).intersectsBox(boxOf(joined))) { rest.push(s); continue; }
            const r = run(joined, s, 'union');
            if (r.kind === 'refused') return null;
            joined = r.mesh;
        }
        return rest.length === shells.length ? null : meshUnionOfParts(joined, rest);
    }
    const boxes = shells.map(boxOf);
    const bBox = boxOf(b);
    const parts: HalfEdgeMesh[] = [];
    for (let i = 0; i < shells.length; i++) {
        // A shell clear of B: kept whole by a difference, dropped by an intersection.
        if (!boxes[i].intersectsBox(bBox)) {
            if (op === 'difference') parts.push(shells[i]);
            continue;
        }
        const r = answer(shells[i], b, op, run);
        if (r === null) return null;
        if (r !== 'none') parts.push(r);
    }
    if (parts.length === 0) return null;
    return meshUnionOfParts(parts[0], parts.slice(1));
}
