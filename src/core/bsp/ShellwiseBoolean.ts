/**
 * A difference or intersection taken one closed shell of A at a time, when
 * the exact engine refuses A whole. Both distribute over A's shells:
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
 * Only when no two of A's shells overlap: shells that overlap stand for
 * their union, which the BSP engine forms (IFC duplex-apartment). Joining
 * them first by exact unions gave a volume the operands rule out, so that
 * case is left to the fallback.
 * @internal
 */
import { Box3 } from '../math/linear';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { findSolidShells, meshUnionOfParts, solidShellsKeepingIds } from '../half-edge/DisjointShells';
import type { BooleanOp } from './Recombine';
import type { exactBoolean } from './ExactBoolean';

const boxOf = (m: HalfEdgeMesh): Box3 => new Box3().setFromPoints([...m.vertices.values()].map((v) => v.position));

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
 * The shell-by-shell answer, or `null` when A has one shell, the operation
 * is a union, two of A's shells overlap (or whether they do cannot be
 * told), or the exact engine refuses some shell.
 * @internal
 */
export function exactShellByShell(a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp, run: typeof exactBoolean): HalfEdgeMesh | null {
    if (op === 'union') return null;
    const { solids } = findSolidShells(a);
    if (solids.length < 2) return null;
    const shells = solidShellsKeepingIds(a, solids);
    const boxes = shells.map(boxOf);
    // Touching, not overlapping: each pair whose boxes meet shares no volume.
    for (let i = 0; i < shells.length; i++) {
        for (let j = i + 1; j < shells.length; j++) {
            if (boxes[i].intersectsBox(boxes[j]) && answer(shells[i], shells[j], 'intersection', run) !== 'none') return null;
        }
    }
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
