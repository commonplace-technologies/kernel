/**
 * Orient a shell right side out when a drawn line closes it.
 *
 * A solid drawn edge by edge (the Line tool's op, `makeFaceEdgeWithCrossings`)
 * takes its winding from its first face, and a first face of fresh vertices
 * takes its winding from the direction it was drawn in: the house drawn
 * outline first closed inside out (signed volume −10), and so did about one
 * hand-drawn tetrahedron in five. The command boundary turned such a shell
 * over afterwards (`ShellOrientationNormalizer`), but only for
 * a mesh that is one closed shell, and only once the command commits.
 *
 * Here the draw does it as the shell closes. Face detection notes a face it
 * mints with a face across every one of its edges (the last face of a
 * shell: {@link noteClosingFace}); when the draw finishes, each such face's
 * shell is turned over if it encloses negative volume
 * ({@link withShellClosure}).
 *
 * Deliberately narrow, as the normalizer is:
 * - only shells the draw closed (a line drawn on a solid that was already
 *   closed never turns it over: a void Context's shell stays negative);
 * - only polyhedral shells (straight edges, flat or ruled faces), measured
 *   by their corners; a curved shell is left to the normalizer, which
 *   measures it on the composer's soup;
 * - never a shell that overlaps another closed shell of the mesh (a solid
 *   with a void drawn inside it has two shells wound opposite ways, and
 *   which is which is not the draw's to decide), nor one that touches
 *   other faces at a vertex, nor one with a zero-volume (flat) interior.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { reverseFreeSheet } from './MeshReverse';

interface Scope {
    depth: number;
    faces: Face[];
}

const scopes = new WeakMap<HalfEdgeMesh, Scope>();

/**
 * Run `draw` on `mesh`; afterwards orient every shell a face minted during
 * it closed. Nested scopes orient once, when the outermost one ends. A draw
 * that throws orients nothing.
 *
 * @internal
 */
export function withShellClosure<T>(mesh: HalfEdgeMesh, draw: () => T): T {
    let scope = scopes.get(mesh);
    if (!scope) {
        scope = { depth: 0, faces: [] };
        scopes.set(mesh, scope);
    }
    scope.depth++;
    let result: T;
    try {
        result = draw();
    } catch (e) {
        scope.depth--;
        if (scope.depth === 0) scope.faces = [];
        throw e;
    }
    scope.depth--;
    if (scope.depth === 0) {
        const faces = scope.faces;
        scope.faces = [];
        for (const f of faces) orientShellOf(mesh, f);
    }
    return result;
}

/**
 * Face detection minted `face` with a face across every edge: it may be the
 * last face of a shell. Recorded only inside {@link withShellClosure}.
 *
 * @internal
 */
export function noteClosingFace(mesh: HalfEdgeMesh, face: Face): void {
    const scope = scopes.get(mesh);
    if (scope && scope.depth > 0) scope.faces.push(face);
}

/** The faces joined to `face` along edges, or `null` if that shell is not closed and polyhedral. */
function closedShellOf(face: Face, cap: number): Face[] | null {
    const shell = new Set<Face>();
    const queue: Face[] = [face];
    while (queue.length > 0) {
        const f = queue.pop()!;
        if (shell.has(f)) continue;
        if (shell.size >= cap) return null;
        shell.add(f);
        if (f.surface.kind !== 'planar' && f.surface.kind !== 'ruled') return null;
        for (const h of loopHalfEdges(f, cap)) {
            if (h === null) return null;
            const across = h.twin?.face ?? null;
            if (across === null || h.radialNext !== null || h.curve.type !== 'line') return null;
            if (!shell.has(across)) queue.push(across);
        }
    }
    return [...shell];
}

function* loopHalfEdges(f: Face, cap: number): Generator<HalfEdge | null> {
    for (const start of [f.outerLoop, ...f.innerLoops]) {
        if (!start) continue;
        let h: HalfEdge = start;
        let steps = 0;
        do {
            yield h;
            if (!h.next || ++steps > cap) { yield null; return; }
            h = h.next;
        } while (h !== start);
    }
}

/** 6 × the signed volume, and the area, of a closed polyhedral shell, by corner fans about its centroid. */
function measure(shell: readonly Face[], cap: number): { volume6: number; area: number; points: Vector3[] } {
    const points: Vector3[] = [];
    for (const f of shell) for (const h of loopHalfEdges(f, cap)) if (h) points.push(h.vertex.position);
    const c = new Vector3();
    for (const p of points) c.add(p);
    c.multiplyScalar(1 / Math.max(points.length, 1));
    let volume6 = 0;
    let area = 0;
    const a = new Vector3();
    const b = new Vector3();
    for (const f of shell) {
        for (const start of [f.outerLoop, ...f.innerLoops]) {
            if (!start) continue;
            const loop: Vector3[] = [];
            let h: HalfEdge = start;
            let steps = 0;
            do {
                loop.push(h.vertex.position);
                h = h.next!;
            } while (h !== start && ++steps <= cap);
            for (let i = 1; i + 1 < loop.length; i++) {
                a.subVectors(loop[i], loop[0]);
                b.subVectors(loop[i + 1], loop[0]);
                const cross = a.clone().cross(b);
                area += cross.length() / 2;
                volume6 += loop[0].clone().sub(c).dot(cross);
            }
        }
    }
    return { volume6, area, points };
}

function boxOf(points: readonly Vector3[]): { min: Vector3; max: Vector3 } {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const p of points) { min.min(p); max.max(p); }
    return { min, max };
}

/** Is any other closed shell of `mesh` overlapping `box`? */
function overlapsAnotherClosedShell(mesh: HalfEdgeMesh, own: ReadonlySet<Face>, box: { min: Vector3; max: Vector3 }, cap: number): boolean {
    const seen = new Set<Face>(own);
    for (const f of mesh.faces.values()) {
        if (seen.has(f)) continue;
        const shell = closedShellOf(f, cap);
        if (shell === null) {
            seen.add(f);
            continue;
        }
        for (const g of shell) seen.add(g);
        const points: Vector3[] = [];
        for (const g of shell) for (const h of loopHalfEdges(g, cap)) if (h) points.push(h.vertex.position);
        const other = boxOf(points);
        if (other.min.x <= box.max.x && other.max.x >= box.min.x
            && other.min.y <= box.max.y && other.max.y >= box.min.y
            && other.min.z <= box.max.z && other.max.z >= box.min.z) return true;
    }
    return false;
}

function orientShellOf(mesh: HalfEdgeMesh, face: Face): void {
    // The face itself: a route tried and rolled back (`LiveSpeculation.ts`) leaves its faces noted.
    if (mesh.faces.get(face.id) !== face) return;
    const cap = mesh.halfEdges.size + 1;
    const shell = closedShellOf(face, cap);
    if (shell === null) return;
    const { volume6, area, points } = measure(shell, cap);
    if (volume6 >= 0) return;
    // A flat (zero-volume) shell has no inside to face.
    const band = planarityBand(scaleFor(points), getPlanarityRel());
    if (-volume6 / 6 <= band * area) return;
    const box = boxOf(points);
    if (overlapsAnotherClosedShell(mesh, new Set(shell), box, cap)) return;
    reverseFreeSheet(mesh, face);
}
