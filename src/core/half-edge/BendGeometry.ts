/**
 * Geometry helpers of the ADR-100 bend re-solve (`BendResolve.ts`): loop
 * areas and normals, the least rotation between two planes, whether a
 * collapsed edge can weld, and what the moved vertex set is. Split out of
 * `BendResolve.ts` (file-size ratchet).
 */
import { Matrix4, Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { BendWeld, MoveOperandClass } from './BendResolve';
import type { BendPlane as Plane } from './BendPlaneFit';
import { solvePlaneVertex } from './PlaneResolve';
import { collectVertexFans, edgeStoresRadialRing, isRingCorruption } from './RadialRingCore';
import { TOLERANCES } from '../math/KernelTolerances';

/** `sin²` between two planes under which their line of meeting has no stable direction. */
const MIN_SIN_SQ = TOLERANCES.planeResolveMinSinSq;

/** Twice the signed area of a loop along `n`. */
/** @internal */
export function signedArea2(loop: readonly Vector3[], n: Vector3): number {
    const a = new Vector3();
    const b = new Vector3();
    const c = new Vector3();
    let sum = 0;
    for (let i = 1; i + 1 < loop.length; i++) {
        a.subVectors(loop[i], loop[0]);
        b.subVectors(loop[i + 1], loop[0]);
        sum += c.crossVectors(a, b).dot(n);
    }
    return sum;
}

/**
 * Would the bilinear twist through the four corners `p` (in loop order)
 * turn over? Its normal `S_u × S_v` is linear in `(u, v)` (the `D × D`
 * term vanishes), so two points of the patch face opposite ways exactly
 * when two corners do; a concave quad's reflex corner always opposes the
 * other three, and a convex quad turns over when a corner is pushed
 * through. The ruling (2026-10-24) folds such a quad instead of
 * twisting it.
 * @internal
 */
export function bilinearTurnsOver(p: readonly Vector3[]): boolean {
    const corner = (i: number): Vector3 => {
        const at = p[i];
        const next = new Vector3().subVectors(p[(i + 1) % 4], at);
        const prev = new Vector3().subVectors(p[(i + 3) % 4], at);
        return next.cross(prev);
    };
    const c = [0, 1, 2, 3].map(corner);
    for (let i = 0; i < 4; i++) {
        for (let j = i + 1; j < 4; j++) {
            if (c[i].dot(c[j]) < -TOLERANCES.flatStripFoldRel * c[i].length() * c[j].length()) return true;
        }
    }
    return false;
}

/** Newell's normal of a loop at the given points, unit length. */
/** @internal */
export function loopNormal(loop: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < loop.length; i++) {
        const a = loop[i];
        const b = loop[(i + 1) % loop.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n.normalize();
}

/** The largest distance between two corners of `faces`: the region's size. */
/** @internal */
export function faceExtent(mesh: HalfEdgeMesh, faces: Iterable<Face>): number {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const face of faces) {
        for (const v of mesh.getFaceVertices(face, 'outer')) { min.min(v.position); max.max(v.position); }
    }
    return Number.isFinite(min.x) ? max.distanceTo(min) : 0;
}

/**
 * The least rotation that takes plane `from` to plane `to`: about the
 * line where they meet (the one nearest the center of `near`), by the
 * angle between them; a translation along the normal when they are
 * parallel. `null` when the planes face opposite ways.
 */
/** @internal */
export function leastRotation(from: Plane, to: Plane, near: Iterable<Vertex>): Matrix4 | null {
    const center = new Vector3();
    let k = 0;
    for (const v of near) { center.add(v.position); k++; }
    if (k > 0) center.divideScalar(k);
    const cos = from.n.dot(to.n);
    if (!(cos > 0)) return null;
    const axis = new Vector3().crossVectors(from.n, to.n);
    if (axis.lengthSq() < MIN_SIN_SQ) {
        const d = to.n.clone().multiplyScalar(to.c - to.n.dot(center)).addScaledVector(from.n, -(from.c - from.n.dot(center)));
        return new Matrix4().makeTranslation(d.x, d.y, d.z);
    }
    const line = solvePlaneVertex([
        { normal: from.n, rate: from.c - from.n.dot(center) },
        { normal: to.n, rate: to.c - to.n.dot(center) },
    ]);
    if (!line.ok) return null;
    const pivot = center.clone().add(line.rate);
    const angle = Math.atan2(axis.length(), cos);
    return new Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
        .multiply(new Matrix4().makeRotationAxis(axis.normalize(), angle))
        .multiply(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
}

/**
 * Phase 3 (Q4) — can the collapsed edge `he` weld? Its two faces keep at
 * least three corners each, it is a straight edge of one use on both
 * faces' outer loops, the end that goes is one fan of faces (no wire, no
 * other use), the ends share no other neighbor (the weld would double an
 * edge), and neither end splits or welds already. The end that stays is
 * the moved one, if one is; it may have more than one fan (a corner a
 * fin stands on, ADR-110 D4), since the weld changes only the fan the
 * edge is in, and none of its edges' ends.
 */
/** @internal */
export function weldOf(
    mesh: HalfEdgeMesh,
    he: HalfEdge,
    moved: ReadonlyMap<Vertex, Vector3>,
    welded: ReadonlySet<Vertex>,
    splits: ReadonlyMap<Vertex, unknown>,
): BendWeld | null {
    const t = he.twin;
    // A border edge (one face) welds too; a wire (none) does not.
    if (!t || (!he.face && !t.face) || he.face === t.face) return null;
    if (he.curve && he.curve.type !== 'line') return null;
    if (edgeStoresRadialRing(he)) return null;
    const a = t.vertex;
    const b = he.vertex;
    if (a === b || welded.has(a) || welded.has(b) || splits.has(a) || splits.has(b)) return null;
    for (const face of [he.face, t.face]) {
        if (!face) continue;
        const outer = mesh.getFaceHalfEdges(face, 'outer');
        if (outer.length < 4 || !(outer.includes(he) || outer.includes(t))) return null;
    }
    const keep = moved.has(b) && !moved.has(a) ? b : a;
    const drop = keep === a ? b : a;
    // `strict` (the end that goes): one fan, every edge with a face and one use.
    const neighbors = (v: Vertex, strict: boolean): Set<Vertex> | null => {
        let fans: HalfEdge[][];
        try {
            fans = collectVertexFans(v, mesh.halfEdges.size + 1, 'BendResolve.weldOf');
        } catch (e) {
            if (isRingCorruption(e)) return null;
            throw e;
        }
        if (strict && fans.length !== 1) return null;
        const out = new Set<Vertex>();
        for (const fan of fans) {
            for (const h of fan) {
                if (!h.face && !h.twin?.face) return null;
                if (strict && edgeStoresRadialRing(h)) return null;
                out.add(h.vertex);
            }
        }
        return out;
    };
    const nk = neighbors(keep, false);
    const nd = neighbors(drop, true);
    if (!nk || !nd) return null;
    for (const v of nk) if (v !== drop && nd.has(v)) return null;
    return { keepId: keep.id, dropId: drop.id };
}

/** @internal */
export function classifyOperand(
    moved: ReadonlySet<Vertex>,
    carried: readonly Face[],
    loose: ReadonlySet<Vertex>,
    ringBound: number,
): MoveOperandClass {
    if (carried.length > 0) return loose.size === 0 ? 'face' : 'mixed';
    if (moved.size === 1) return 'vertex';
    if (moved.size === 2) {
        const [a, b] = [...moved];
        // Outgoing half-edges of `a`, in every fan (ADR-110 phase 2): is
        // `b` at the far end of one? A ring that does not close is not.
        let fans: HalfEdge[][] = [];
        try {
            fans = collectVertexFans(a, ringBound, 'classifyOperand');
        } catch (e) {
            if (!isRingCorruption(e)) throw e;
        }
        for (const fan of fans) for (const h of fan) if (h.vertex === b) return 'edge';
    }
    return 'mixed';
}

/** An edge has closed up at this fraction of its starting length. */
const CLOSED_EDGE = TOLERANCES.planeResolveCollapse;

/**
 * ADR-100 Phase 3 (Q4) for the plain transform: the edges that `moved`
 * (each moved vertex to its target, the rest staying) shrinks to nothing,
 * as welds. An edge with both ends moved by one translate keeps its
 * length, so only an edge with one end moved can close. `{ blocked }`
 * names the first edge that closes and cannot weld.
 * @internal
 */
export function closingWelds(
    mesh: HalfEdgeMesh,
    moved: ReadonlyMap<Vertex, Vector3>,
): { welds: BendWeld[] } | { blocked: [Vertex, Vertex]; face: Face | null } {
    const welds: BendWeld[] = [];
    const welded = new Set<Vertex>();
    const none = new Map<Vertex, unknown>();
    for (const [v, p] of moved) {
        let fans: HalfEdge[][];
        try {
            fans = collectVertexFans(v, mesh.halfEdges.size + 1, 'BendGeometry.closingWelds');
        } catch (e) {
            if (isRingCorruption(e)) continue;
            throw e;
        }
        for (const out of fans.flat()) {
            const u = out.vertex;
            if (moved.has(u) || welded.has(v)) continue;
            const was = u.position.distanceTo(v.position);
            if (!(u.position.distanceTo(p) <= was * CLOSED_EDGE)) continue;
            const weld = weldOf(mesh, out, moved, welded, none);
            if (!weld) return { blocked: [v, u], face: out.face ?? out.twin?.face ?? null };
            welds.push(weld);
            welded.add(v);
            welded.add(u);
        }
    }
    return { welds };
}
