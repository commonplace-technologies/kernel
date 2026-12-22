/**
 * ADR-091 band 4 — the re-fit of an exact sweep (`SweepExact.ts`), the
 * lazy half of its record (`SweepRecord.ts`, step 3). Ring `j` is the
 * edited profile; every other ring is re-derived from it as the exact
 * Sweep derived it from the authored profile:
 *
 *  - each ring's curved edges are the edited ring's, carried by the
 *    station map (a circle at a miter is an ellipse);
 *  - a strip along an arc is a revolve piece again: its rims are arcs
 *    about the axis the two placements turn about, and each wall is
 *    re-made exact from the profile at its first station
 *    ({@link exactRevolutionWalls});
 *  - a strip along a curved piece of the path reads the piece back off
 *    its own edge at the first corner: a translation (`track`) moves the
 *    piece to each corner again (`SweepTranslation.ts`), a turning frame
 *    in a flat piece's plane (`offset`) takes each corner's offset of it
 *    again (`SweepPlanarCurve.ts`);
 *  - a strip along a line is ruled between its station edges where one
 *    of them is curved.
 *
 * Checks first and changes nothing when the edit is not one the stations
 * carry; a failure while re-deriving puts back what it changed.
 * @internal
 */
import { Vector3, type Matrix4 } from '../math/linear';
import { LINE_CURVE, type EdgeCurve } from './EdgeCurve';
import { makeQuadRuledSurface, type FaceSurface } from './FaceSurface';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { exactRevolutionWalls } from './RevolveExact';
import { isConicCurve, pointOnProfileCurve, profileCurvePieces, type ProfileCurve, type ProfileSegment } from './RevolvePatch';
import { movedVertices, moveTo } from './RevolutionReconcile';
import { curveImage, stationMap } from './SweepMaps';
import type { RefitCurves, SweepDemotion, SweepRecord } from './SweepRecord';
import { collectVertexRing } from './VertexRing';
import { TOLERANCES } from '../math/KernelTolerances';
import { trackImage, translationPatch } from './SweepTranslation';
import { applyPlanarCurveRun } from './SweepPlanarCurve';
import { railPoint, type RailTrimRim } from '../math/RailPairEval';
import { isProfileCurve } from './RevolvePatch';
import * as libm from '../math/fdlibm';

/** Most an arc strip turns, as the exact Sweep cut it (`SweepExact.MAX_STEP`). */
const MAX_STEP = Math.PI / 2;

/** The edge joining `a` and `b`, either way round. */
function edgeBetween(mesh: HalfEdgeMesh, a: Vertex, b: Vertex): HalfEdge | null {
    return mesh.findHalfEdge(a, b) ?? mesh.findHalfEdge(b, a);
}

/**
 * The axis and turn of the station map `m` from one ring to the next on
 * an arc strip: a rotation (a carried record's too, since a similarity
 * conjugates it), `null` when it is not one.
 */
function turnOf(m: Matrix4, tol: number): { axis: { origin: Vector3; direction: Vector3 }; step: number } | null {
    const e = m.elements;
    // Column-major: R(r, c) = e[c * 4 + r].
    const R = (r: number, c: number) => e[c * 4 + r];
    const cos = (R(0, 0) + R(1, 1) + R(2, 2) - 1) / 2;
    const w = new Vector3(R(2, 1) - R(1, 2), R(0, 2) - R(2, 0), R(1, 0) - R(0, 1));
    const sin = w.length() / 2;
    if (sin <= TOLERANCES.sinThetaDegeneracy) return null;
    const step = libm.atan2(sin, cos);
    if (step > MAX_STEP * (1 + TOLERANCES.derivedFollowRel)) return null;
    const direction = w.normalize();
    // The center of a turn by `step` about `direction` that moves the
    // origin by `t`: `½ (t + cot(step/2) · direction × t)`, `t` square to it.
    const t = new Vector3(e[12], e[13], e[14]);
    if (Math.abs(t.dot(direction)) > tol) return null;
    t.addScaledVector(direction, -t.dot(direction));
    const origin = t.clone().add(direction.clone().cross(t).multiplyScalar(1 / libm.tan(step / 2))).multiplyScalar(0.5);
    return { axis: { origin, direction }, step };
}

/**
 * Re-fit the exact sweep `rec` from its edited ring `j`; `target` is
 * where every other ring vertex goes. Returns how to put the re-fit back
 * (the caller's flat-face check may undo it), or why it demotes.
 * @internal
 */
export function refitExactSweep(
    mesh: HalfEdgeMesh,
    rec: SweepRecord,
    j: number,
    target: ReadonlyMap<string, Vector3>,
    tol: number,
    refitCurves?: RefitCurves,
): { undo: () => void } | SweepDemotion {
    const runs = rec.runs!;
    const nRings = rec.rings.length;
    const M = rec.rings[0].length;
    const vert = (k: number, i: number) => mesh.vertices.get(rec.rings[k][i])!;

    // Read the topology the record names: the edge of each profile piece
    // at each ring, and each strip's walls and rims.
    const side: HalfEdge[][] = [];
    for (let k = 0; k < nRings; k++) {
        const row: HalfEdge[] = [];
        for (let i = 0; i < M; i++) {
            const h = edgeBetween(mesh, vert(k, i), vert(k, (i + 1) % M));
            if (!h?.twin) return 'wall-not-matched';
            row.push(h);
        }
        side.push(row);
    }
    const walls: Face[][] = [];
    const rims: HalfEdge[][] = [];
    for (let s = 0; s < runs.length; s++) {
        const b = (s + 1) % nRings;
        const strip: Face[] = [];
        const rim: HalfEdge[] = [];
        for (let i = 0; i < M; i++) {
            const h = side[s][i];
            const f = [h.face, h.twin!.face].find((x) => x && mesh.getFaceVertices(x, 'outer').includes(vert(b, i)));
            const r = edgeBetween(mesh, vert(s, i), vert(b, i));
            if (!f || !r?.twin) return 'wall-not-matched';
            strip.push(f);
            rim.push(r);
        }
        walls.push(strip);
        rims.push(rim);
    }
    const turns = runs.map((run, s) => (run === 'arc' ? turnOf(stationMap(rec, (s + 1) % nRings, s), tol) : null));
    if (runs.some((run, s) => run === 'arc' && !turns[s])) return 'wall-not-matched';

    // The edited ring's curves, by the curve rule first; each must be one
    // the other stations carry: the kind another ring's curve takes when
    // carried here, through its ends, and on an arc strip one piece.
    const edited = new Set<string>();
    for (const h of side[j]) { edited.add(h.id); edited.add(h.twin!.id); }
    refitCurves?.(mesh, edited);
    const other = j === 0 ? 1 : 0;
    const toJ = stationMap(rec, j, other);
    const curves: (ProfileCurve | null)[] = [];
    for (let i = 0; i < M; i++) {
        const h = side[j][i];
        const was = side[other][i].curve;
        const c = h.curve;
        if (was.type === 'line' || c.type === 'line') {
            if (was.type !== c.type) return 'curve-not-refit';
            curves.push(null);
            continue;
        }
        const expect = isConicCurve(was) ? curveImage(was, toJ) : null;
        if (!isConicCurve(c) || !expect || c.type !== expect.type) return 'curve-not-refit';
        const [p, q] = [h.twin!.vertex.position, h.vertex.position];
        const [s0, s1] = [pointOnProfileCurve(c, 0), pointOnProfileCurve(c, 1)];
        const gap = Math.min(Math.max(s0.distanceTo(p), s1.distanceTo(q)), Math.max(s0.distanceTo(q), s1.distanceTo(p)));
        if (gap > tol) return 'curve-not-refit';
        if (runs.includes('arc') && profileCurvePieces(c, MAX_STEP) !== 1) return 'curve-not-refit';
        curves.push(c);
    }

    // Re-derive, keeping what is changed so a failure puts it back.
    const positions = new Map<Vertex, Vector3>();
    for (const vid of target.keys()) {
        const v = mesh.vertices.get(vid)!;
        positions.set(v, v.position.clone());
    }
    const curveLog = new Map<HalfEdge, EdgeCurve>();
    const surfaceLog = new Map<Face, FaceSurface>();
    // Every face round the rings: an arc strip's re-make may retag a cap.
    for (const ring of rec.rings) {
        for (const vid of ring) {
            for (const h of collectVertexRing(mesh.vertices.get(vid)!, mesh.halfEdges.size + 1, 'SweepExactRefit')) {
                for (const e of [h, h.twin]) if (e?.face && !surfaceLog.has(e.face)) surfaceLog.set(e.face, e.face.surface);
            }
        }
    }
    const setCurve = (h: HalfEdge, c: EdgeCurve) => {
        if (!curveLog.has(h)) { curveLog.set(h, h.curve); curveLog.set(h.twin!, h.twin!.curve); }
        h.curve = c;
        h.twin!.curve = c;
    };
    for (const row of rims) for (const h of row) setCurve(h, h.curve);
    const moved = moveTo(mesh, target, tol);
    const undo = () => {
        for (const [v, p] of positions) v.position.copy(p);
        for (const [h, c] of curveLog) h.curve = c;
        for (const [f, sfc] of surfaceLog) f.surface = sfc;
        movedVertices(mesh, moved);
        for (const f of surfaceLog.keys()) if (mesh.faces.has(f.id)) mesh.reindexFace(f);
    };
    const fail = (): SweepDemotion => { undo(); return 'wall-not-matched'; };

    // Every other ring's curved edges: the edited ones carried there.
    for (let k = 0; k < nRings; k++) {
        if (k === j) continue;
        const m = stationMap(rec, k, j);
        for (let i = 0; i < M; i++) {
            const c = curves[i];
            if (!c) continue;
            const img = curveImage(c, m);
            if (!img) return fail();
            setCurve(side[k][i], img);
        }
    }
    // Each arc strip a revolve piece again.
    for (let s = 0; s < runs.length; s++) {
        const turn = turns[s];
        if (turn) {
            const wasArc = rims[s].map((h) => curveLog.get(h)!.type === 'arc');
            for (const h of rims[s]) setCurve(h, LINE_CURVE);
            const profile: ProfileSegment[] = side[s].map((h) => {
                const c = h.curve;
                const [p, q] = [h.twin!.vertex.position.clone(), h.vertex.position.clone()];
                if (!isConicCurve(c)) return { a: p, b: q, curve: null };
                // The segment runs from the curve's start.
                const fromP = pointOnProfileCurve(c, 0).distanceTo(p) <= pointOnProfileCurve(c, 0).distanceTo(q);
                return fromP ? { a: p, b: q, curve: c } : { a: q, b: p, curve: c };
            });
            try {
                exactRevolutionWalls(mesh, walls[s], turn.axis, turn.step, profile);
            } catch {
                return fail();
            }
            if (rims[s].some((h, i) => (h.curve.type === 'arc') !== wasArc[i])) return fail();
        }
    }
    // Each strip along a curved piece: the piece read back off its first
    // corner's edge (as it was), then every corner's edge and wall again.
    for (let s = 0; s < runs.length; s++) {
        if (runs[s] !== 'track' && runs[s] !== 'offset') continue;
        const b = (s + 1) % nRings;
        const ringS = rec.rings[s].map((vid) => mesh.vertices.get(vid)!);
        const ringB = rec.rings[b].map((vid) => mesh.vertices.get(vid)!);
        const was = curveLog.get(rims[s][0]) ?? rims[s][0].curve;
        try {
            if (runs[s] === 'offset') {
                if (was.type !== 'trim-rim') return fail();
                const host = (was as RailTrimRim).host;
                const normal = railPoint(host.railB, 0).sub(railPoint(host.railA, 0)).normalize();
                applyPlanarCurveRun(mesh, { kind: 'offset', curve: host.railA, normal }, ringS, ringB, walls[s]);
                continue;
            }
            if (!isProfileCurve(was)) return fail();
            // The piece's end at the strip's first corner, as it stood.
            const old = positions.get(ringS[0]) ?? ringS[0].position;
            const ends = [pointOnProfileCurve(was, 0), pointOnProfileCurve(was, 1)];
            const run = { kind: 'track' as const, curve: was, from: ends[0].distanceTo(old) <= ends[1].distanceTo(old) ? ends[0] : ends[1] };
            for (let i = 0; i < M; i++) {
                const img = trackImage(run, ringS[i].position);
                if (!img) return fail();
                setCurve(rims[s][i], img);
            }
            for (let i = 0; i < M; i++) {
                const c = side[s][i].curve;
                if (!isProfileCurve(c)) continue;
                const corners = mesh.getFaceVertices(walls[s][i], 'outer').map((v) => v.position);
                const patch = translationPatch(c, pointOnProfileCurve(c, 0), run, corners);
                if (!patch) return fail();
                walls[s][i].surface = patch;
            }
        } catch {
            return fail();
        }
    }
    // Then, as the Sweep does, every wall left a quad with a curved side
    // ruled between its station edges: a line strip's, and one an arc
    // strip's re-make retagged flat by its corners.
    for (const f of walls.flat()) {
        if (f.surface.kind !== 'ruled' && f.surface.kind !== 'planar') continue;
        const hes = mesh.getFaceHalfEdges(f, 'outer');
        if (hes.length === 4 && hes.some((h) => h.curve.type !== 'line')) f.surface = makeQuadRuledSurface(hes);
    }
    for (const f of surfaceLog.keys()) mesh.reindexFace(f);
    return { undo };
}
