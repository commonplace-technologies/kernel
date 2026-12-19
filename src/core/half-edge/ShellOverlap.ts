/**
 * Two closed shells one step made, whose insides overlap: what a sweep
 * past a turn tighter than its profile, or a revolve across its axis
 * through more than a half turn, built before it united its pieces
 * (kernel issue 262). Each shell is valid on its own and the validator
 * passed the pair, but a reading of the solid's volume sums the shells,
 * so it counts the overlap twice.
 *
 * Read on the exact faces (`ExactSolidClassify.ts`): a corner of one
 * shell, or a point inside one of its faces, that lies inside the other
 * shell (`in`, not within the classifier's band of its surface) is a
 * point where the two insides overlap, since every neighborhood of a
 * point of a shell's surface holds points inside that shell. Shells that
 * only touch (a cap against a cap, two halves of a revolve meeting along
 * its axis) read `on` there and do not overlap. Two shells whose
 * surfaces cross with no corner and no face's sample point of either
 * inside the other (a thin sliver of overlap) are not seen: the check
 * says when it found an overlap, never that there is none.
 *
 * Only shells the step made are compared. Solids a person placed into
 * one another stay as they are, composited (ADR-090), and a copy of them
 * does too.
 * @internal
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { shellAabb } from './DisjointShells';
import { aabbOverlap } from './VolumeClassifier';
import { interiorSamplePoint, shellClassifier } from './ExactSolidClassify';
import type { Vector3 } from '../math/linear';

/** The points of a shell read against another: its corners, and one point inside each face. */
function probesOf(mesh: HalfEdgeMesh, faces: readonly Face[]): Vector3[] {
    const out: Vector3[] = [];
    const seen = new Set<string>();
    for (const f of faces) {
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            if (seen.has(h.vertex.id)) continue;
            seen.add(h.vertex.id);
            out.push(h.vertex.position);
        }
        const s = interiorSamplePoint(f, { faces: mesh.faces });
        if (s.kind === 'sample') out.push(s.point);
    }
    return out;
}

/** Does a probe of `a` lie inside `b`? */
function reachesInto(mesh: HalfEdgeMesh, a: readonly Face[], b: readonly Face[]): boolean {
    const inB = shellClassifier(mesh, { faces: b });
    for (const p of probesOf(mesh, a)) {
        const c = inB(p);
        if (c.kind === 'classified' && c.side === 'in') return true;
    }
    return false;
}

/**
 * The first pair of `shells` (each the faces of one closed shell of
 * `mesh`) whose insides overlap, as indices into `shells`, or `null` when
 * none is found (see the module for what can be missed). Shells whose
 * boxes do not meet are not read.
 * @internal
 */
export function overlappingShellPair(mesh: HalfEdgeMesh, shells: readonly (readonly Face[])[]): [number, number] | null {
    if (shells.length < 2) return null;
    const boxes = shells.map((s) => shellAabb(mesh, new Set(s.map((f) => f.id))));
    for (let i = 0; i < shells.length; i++) {
        const a = boxes[i];
        if (!a) continue;
        for (let j = i + 1; j < shells.length; j++) {
            const b = boxes[j];
            if (!b || !aabbOverlap(a, b, 0)) continue;
            if (reachesInto(mesh, shells[i], shells[j]) || reachesInto(mesh, shells[j], shells[i])) return [i, j];
        }
    }
    return null;
}

/**
 * The closed shells of `mesh` every face of which `made` names, each as
 * its faces: the solids one step built.
 * @internal
 */
export function madeClosedShells(mesh: HalfEdgeMesh, made: ReadonlySet<string>): Face[][] {
    const seen = new Set<string>();
    const out: Face[][] = [];
    for (const id of made) {
        const seed = mesh.faces.get(id);
        if (!seed || seen.has(id)) continue;
        const shell: Face[] = [];
        let closed = true;
        const stack = [seed];
        seen.add(id);
        while (stack.length > 0) {
            const f = stack.pop()!;
            shell.push(f);
            if (!made.has(f.id)) closed = false;
            for (const h of mesh.getFaceHalfEdges(f, 'all')) {
                const g = h.twin?.face;
                if (!g) { closed = false; continue; }
                if (!seen.has(g.id)) { seen.add(g.id); stack.push(g); }
            }
        }
        if (closed) out.push(shell);
    }
    return out;
}

/**
 * Validator rule 44, for the faces one step made (`made`): no two closed
 * shells it built overlap. One error per pair found, naming a face of
 * each.
 * @internal
 */
export function madeShellsOverlap(mesh: HalfEdgeMesh, made: ReadonlySet<string>): string[] {
    const shells = madeClosedShells(mesh, made);
    const pair = overlappingShellPair(mesh, shells);
    if (!pair) return [];
    const [i, j] = pair;
    return [`Shells of faces ${shells[i][0].id} and ${shells[j][0].id}: the step made both, and their insides overlap (rule 44)`];
}
