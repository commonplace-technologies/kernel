/**
 * An operand turned inside out, which neither Boolean engine can cut, and
 * a cheap look at whether an operand can be one.
 * @internal
 */
import { Box3, Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import type { HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { findSolidShells, solidShellsKeepingIds } from '../half-edge/DisjointShells';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from '../half-edge/FaceBounds';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { say, sentences } from '../messages/say';

/**
 * Why the Boolean of `a` and `b` is refused for an operand turned inside
 * out, or `null`: a closed operand (closed shells only) whose faces face
 * in bounds a negative volume, which neither engine can cut (clean
 * refusals). A void shell inside a solid is not one: the
 * operand's whole volume is what counts.
 * @internal
 */
export function insideOutOperand(a: HalfEdgeMesh, b: HalfEdgeMesh): string | null {
    const inverted = (m: HalfEdgeMesh) => {
        const { solids, hasSketch } = findSolidShells(m);
        if (hasSketch || solids.length === 0) return false;
        return computeSignedVolume(m) < 0 || (solids.length > 1 && hasLooseInvertedShell(m, solids));
    };
    const which = inverted(a) ? (inverted(b) ? 'both' : 'first') : inverted(b) ? 'second' : null;
    return which && sentences(say('boolean.inside-out', { which }));
}

/**
 * Whether one closed shell of `mesh` is inside out and lies in no other:
 * not a void (a void is wound inward inside the shell it hollows), but a
 * solid of its own turned over, which the operand's total signed volume
 * hides when its other shells outweigh it. Lenient both ways, so a void is
 * never refused: the inverted shell's box is its corners' (no larger than
 * it), and each other shell's is conservative (`computeFaceBoundingSphere`;
 * a face with no bound makes it hold everything).
 */
function hasLooseInvertedShell(mesh: HalfEdgeMesh, solids: readonly Set<string>[]): boolean {
    const shells = solidShellsKeepingIds(mesh, solids);
    const volumes = shells.map((s) => computeSignedVolume(s));
    if (!volumes.some((v) => v < -TOLERANCES.signedVolume)) return false;
    const sphere: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
    const outer = (shell: HalfEdgeMesh): Box3 | null => {
        const box = new Box3();
        for (const f of shell.faces.values()) {
            if (!computeFaceBoundingSphere(f, null, sphere)) {
                if (!(sphere.maxRsq < Infinity)) return null;
                const r = Math.sqrt(sphere.maxRsq);
                box.expandByPoint(new Vector3(sphere.cx - r, sphere.cy - r, sphere.cz - r));
                box.expandByPoint(new Vector3(sphere.cx + r, sphere.cy + r, sphere.cz + r));
            }
        }
        for (const v of shell.vertices.values()) box.expandByPoint(v.position);
        return box;
    };
    return shells.some((shell, i) => {
        if (!(volumes[i] < -TOLERANCES.signedVolume)) return false;
        const own = new Box3();
        for (const v of shell.vertices.values()) own.expandByPoint(v.position);
        return !shells.some((other, j) => {
            if (j === i || !(volumes[j] > 0)) return false;
            const box = outer(other);
            return box === null || box.containsBox(own);
        });
    });
}

/**
 * Whether `mesh` is one closed shell that plainly faces out: the solid its
 * edges span, each face a fan of its loops' chords about one point, has a
 * positive volume. No surface is measured, so it takes milliseconds where
 * {@link computeSignedVolume} can take a minute (ABC 00069097: 466 freeform
 * faces, 45 s). `false` says nothing: it is also the answer for a solid with
 * a whole circle, whose walk is not read off the face
 * (`selfLoopArcForward`). The fans are not the faces, so a `true` may only
 * decide in what order things are asked, never what a Boolean may return.
 * @internal
 */
export function plainlyFacesOut(mesh: HalfEdgeMesh): boolean {
    const { solids, hasSketch } = findSolidShells(mesh);
    if (hasSketch || solids.length !== 1) return false;
    const chords = new Map<HalfEdge, Vector3[]>();
    let six = 0;
    for (const face of mesh.faces.values()) {
        let apex: Vector3 | null = null;
        for (const start of [face.outerLoop, ...face.innerLoops]) {
            if (!start) return false;
            let h: HalfEdge = start;
            for (let steps = 0; ; steps++) {
                if (steps > mesh.halfEdges.size || !h.next || !h.twin || h.vertex === h.twin.vertex) return false;
                // Both halves of an edge read one set of chords, so the fans close.
                let points = chords.get(h.twin)?.slice().reverse();
                if (!points) {
                    try { points = h.curve.type === 'line' ? [h.twin.vertex.position, h.vertex.position] : tessellateHalfEdge(h, undefined, mesh); } catch { return false; }
                    chords.set(h, points);
                }
                apex ??= points[0];
                for (let i = 1; i < points.length; i++) six += apex.dot(new Vector3().crossVectors(points[i - 1], points[i]));
                h = h.next;
                if (h === start) break;
            }
        }
    }
    return six / 6 > TOLERANCES.signedVolume;
}
