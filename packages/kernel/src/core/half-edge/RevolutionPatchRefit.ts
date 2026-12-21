/**
 * ADR-028 R4 slice 5 — band 4 on the patches, the lazy half of
 * `RevolutionRecord.ts`. A profile edit on a revolve with rational
 * patches re-runs the Revolve's derivation on the moved profile. It needs
 * the Revolve builders (`RevolveExact`, `RevolvePatch`), which are not on
 * first paint, so it is registered in the lazy developed-arc chunk
 * (`DevelopedArcImpl.revolutionPatchRefit`); until that has loaded a
 * reconcile that needs it demotes the record with
 * `patch-refit-not-loaded`.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { EdgeCurve } from './EdgeCurve';
import type { FaceSurface } from './FaceSurface';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexRing } from './VertexRing';
import {
    isProfileCurve,
    pointOnProfileCurve,
    profileCurvePieces,
    turnProfileCurve,
    type ProfileCurve,
} from './RevolvePatch';
import { poleFaceSurface } from './RevolvePoleFaces';
import {
    profileArcMeetsAxis,
    revolveMeridianIsSimple,
    revolvedWallPatch,
    rimArcAboutAxis,
} from './RevolveExact';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { railIsPoint } from '../math/RailPairSurface';
import { movedVertices, moveTo } from './RevolutionReconcile';
import {
    distanceToAxis,
    type RevolutionDemotion,
    type RevolutionReconcileOptions,
    type RevolutionRecord,
} from './RevolutionRecord';

/** The half-edge of the edge joining `a` and `b`, either way round. */
function halfEdgeBetween(mesh: HalfEdgeMesh, a: Vertex, b: Vertex): HalfEdge | null {
    if (!a.halfEdge || a === b) return null;
    for (const h of collectVertexRing(a, mesh.halfEdges.size + 1, 'RevolutionRecord')) {
        for (const e of [h, h.twin]) {
            if (!e?.twin) continue;
            if ((e.vertex === a && e.twin.vertex === b) || (e.vertex === b && e.twin.vertex === a)) return e;
        }
    }
    return null;
}

/** Turn `theta` into (−π, π]. */
function wrapTurn(theta: number): number {
    let t = theta;
    while (t > Math.PI) t -= 2 * Math.PI;
    while (t <= -Math.PI) t += 2 * Math.PI;
    return t;
}

/**
 * ADR-028 R4 slice 5 — the re-fit of a revolve with patches: ring `j` is
 * the edited profile, `target` where every other ring vertex goes. Runs
 * the derivation the Revolve ran (`exactRevolutionWalls`) on the moved
 * profile, without its reading: the record says which edge is which
 * meridian at which station. Checks first and changes nothing when the
 * topology no longer fits; a failure while re-deriving puts back what it
 * changed. Returns `null` when re-fitted, else why it demotes.
 * @internal
 */
export function refitPatchedRevolution(
    mesh: HalfEdgeMesh,
    rec: RevolutionRecord,
    j: number,
    poles: ReadonlySet<string>,
    target: ReadonlyMap<string, Vector3>,
    tol: number,
    options: RevolutionReconcileOptions,
): RevolutionDemotion | null {
    const nRings = rec.rings.length;
    const n = rec.rings[0].length;
    const vert = (k: number, i: number) => mesh.vertices.get(rec.rings[k][i])!;
    // The meridians: `side[k][i]` joins profile points `i` and `i + 1` at
    // ring `k` (the last to the first on a closed profile). None between
    // two poles: that edge is on the axis.
    const closed = n > 2 && halfEdgeBetween(mesh, vert(0, n - 1), vert(0, 0)) !== null;
    const pieces = closed ? n : n - 1;
    const side: (HalfEdge | null)[][] = [];
    const meridianOf = new Map<string, { k: number; i: number }>();
    for (let k = 0; k < nRings; k++) {
        const row: (HalfEdge | null)[] = [];
        for (let i = 0; i < pieces; i++) {
            const a = rec.rings[k][i], b = rec.rings[k][(i + 1) % n];
            const h = poles.has(a) && poles.has(b) ? null : halfEdgeBetween(mesh, vert(k, i), vert(k, (i + 1) % n));
            if (!h && !(poles.has(a) && poles.has(b))) return 'wall-not-matched';
            row.push(h);
            if (h) { meridianOf.set(h.id, { k, i }); meridianOf.set(h.twin!.id, { k, i }); }
        }
        side.push(row);
    }
    // The edited profile's curves, by the curve rule first.
    const edited = new Set<string>();
    for (const h of side[j]) if (h) { edited.add(h.id); edited.add(h.twin!.id); }
    options.refitCurves?.(mesh, edited);
    const other = (j + 1) % nRings;
    const curves: (ProfileCurve | null)[] = [];
    for (let i = 0; i < pieces; i++) {
        const h = side[j][i];
        if (!h) { curves.push(null); continue; }
        const c = h.curve;
        const was = side[other][i]!.curve;
        if (c.type === 'line') {
            if (was.type !== 'line') return 'curve-kind-changed';
            curves.push(null);
            continue;
        }
        if (!isProfileCurve(c)) return 'curve-kind-changed';
        if (c.type !== was.type) return 'curve-kind-changed';
        const ends = [pointOnProfileCurve(c, 0), pointOnProfileCurve(c, 1)];
        const [p, q] = [h.vertex.position, h.twin!.vertex.position];
        const gap = Math.min(
            Math.max(ends[0].distanceTo(p), ends[1].distanceTo(q)),
            Math.max(ends[0].distanceTo(q), ends[1].distanceTo(p)));
        if (gap > tol) return 'curve-not-refit';
        // Each piece is at most a quarter-turn, as the Revolve cut it.
        if (profileCurvePieces(c, Math.PI / 2) !== 1) return 'piece-count-changed';
        curves.push(c);
    }
    // The profile must still be a meridian: in a half-plane of the axis,
    // simple, on it only at its poles.
    const points = rec.rings[j].map((vid) => mesh.vertices.get(vid)!.position);
    for (let i = 0; i < n; i++) {
        if (!poles.has(rec.rings[j][i]) && distanceToAxis(rec.axis, points[i]) <= tol) return 'not-a-meridian';
    }
    if (!revolveMeridianIsSimple(points, rec.axis, closed, curves) || profileArcMeetsAxis(points, curves, rec.axis)) {
        return 'not-a-meridian';
    }

    // Re-derive, keeping what is changed so a failure puts it back.
    const positions = new Map<Vertex, Vector3>();
    const curveLog = new Map<HalfEdge, EdgeCurve>();
    const surfaceLog = new Map<Face, FaceSurface>();
    for (const vid of target.keys()) {
        const v = mesh.vertices.get(vid)!;
        positions.set(v, v.position.clone());
    }
    const setCurve = (h: HalfEdge, c: EdgeCurve) => {
        if (!curveLog.has(h)) { curveLog.set(h, h.curve); curveLog.set(h.twin!, h.twin!.curve); }
        h.curve = c;
        h.twin!.curve = c;
    };
    const setSurface = (f: Face, sfc: FaceSurface) => {
        if (!surfaceLog.has(f)) surfaceLog.set(f, f.surface);
        f.surface = sfc;
    };
    const moved = moveTo(mesh, target, tol);
    const fail = (): RevolutionDemotion => {
        for (const [v, p] of positions) v.position.copy(p);
        for (const [h, c] of curveLog) h.curve = c;
        for (const [f, sfc] of surfaceLog) f.surface = sfc;
        movedVertices(mesh, moved);
        for (const f of surfaceLog.keys()) mesh.reindexFace(f);
        return 'wall-not-matched';
    };
    // Every other station's meridian: the edited curve turned to it.
    for (let k = 0; k < nRings; k++) {
        if (k === j) continue;
        for (let i = 0; i < pieces; i++) {
            const c = curves[i];
            if (c) setCurve(side[k][i]!, turnProfileCurve(c, rec.axis, rec.angles[k] - rec.angles[j]));
        }
    }
    // Every rim: the arc about the axis between one point at two stations.
    for (let k = 0; k < nRings; k++) {
        const k2 = (k + 1) % nRings;
        if (k2 === k) continue;
        for (let i = 0; i < n; i++) {
            if (poles.has(rec.rings[k][i])) continue;
            const h = halfEdgeBetween(mesh, vert(k, i), vert(k2, i));
            if (!h || h.curve.type !== 'arc') continue;
            const arc = rimArcAboutAxis(h.twin!.vertex.position, h.vertex.position, rec.axis, tol);
            if (!arc) return fail();
            setCurve(h, arc);
        }
    }
    // Every wall of the profile: a patch is the piece turned through its
    // station; a pole triangle of a straight piece is read off its rim
    // and apex (a cone tip or a flat sector).
    const onAxis = (p: Vector3) => distanceToAxis(rec.axis, p) <= tol;
    const walls = new Set<Face>();
    for (const row of side) for (const h of row) for (const e of h ? [h, h.twin!] : []) if (e.face) walls.add(e.face);
    for (const f of walls) {
        const hes = mesh.getFaceHalfEdges(f, 'outer');
        if (f.surface.kind === 'rational-bezier-bicubic-patch') {
            const sides = hes.filter((h) => meridianOf.has(h.id));
            if (sides.length !== 2 || f.innerLoops.length > 0) return fail();
            const [m1, m2] = sides.map((h) => meridianOf.get(h.id)!);
            const curve = curves[m1.i];
            if (m1.i !== m2.i || m1.k === m2.k || !curve) return fail();
            const at1 = sides[0].curve;
            if (!isProfileCurve(at1)) return fail();
            const theta = wrapTurn(rec.angles[m2.k] - rec.angles[m1.k]);
            const surface = revolvedWallPatch(hes.map((h) => h.vertex.position), at1, vert(m1.k, m1.i).position, theta, rec.axis, onAxis, tol);
            if (!surface) return fail();
            setSurface(f, surface);
        } else if (hes.length === 3 && hes.some((h) => poles.has(h.vertex.id))
            && (f.surface.kind === 'planar' || (f.surface.kind === 'trimmed-rail' && (railIsPoint(f.surface.rails.railA) || railIsPoint(f.surface.rails.railB))))) {
            const surface = poleFaceSurface(mesh, f);
            if (!surface || (surface.kind === 'trimmed-rail' && trimmedRailImplOrNull() === null)) return fail();
            setSurface(f, surface);
        }
    }
    for (const f of surfaceLog.keys()) mesh.reindexFace(f);
    return null;
}

