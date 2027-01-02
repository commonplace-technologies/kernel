/**
 * ADR-108 Layer 4 — a sweep along lines (and arcs) whose run is too short to miter.
 *
 * Along a path of lines the profile is carried by the least turn at each
 * corner and each corner is a miter: the walls of a run stop on the plane
 * that halves the corner. Where a run is shorter than the profile reaches
 * round a corner beside it, that plane passes behind the run's start (or
 * behind the miter at its other end) for part of the profile, and the
 * mitered walls turn round and run back through the solid. The result
 * folded through itself and still passed the checks: a square side 1 along
 * (0, 0, 0), (0, 0, 0.5), (2, 0, -0.5) came out at volume 1.49 where the
 * solid is 2.83 (#1766).
 *
 * What the sweep means is what it means where the runs are long: the
 * solid the profile passes through along each run, each corner filled out
 * to its miter. So it is built in pieces, as a sweep past a tight arc is
 * (`SweepTightTurn.ts`):
 *
 * - each run, the profile placed where the run starts and extruded along
 *   it, a prism of its own; an arc joined smoothly to the runs beside it,
 *   the profile revolved about its axis (#1780);
 * - each corner, the part of its miter outside the two prisms: the run
 *   into it carried on past it and cut at the miter plane, and the run out
 *   of it carried back before it and cut there too, each also cut to the
 *   planes square to the two runs at the corner, moved into the runs by a
 *   third of the shorter run or the reach (what the cuts keep past the wedge
 *   lies in the prisms). Every wall is the profile extruded, cut by planes.
 *
 * The verb cuts each extension and unites the pieces with the exact
 * Boolean engine (`uniteMadeShells.ts`), or refuses the sweep. Where every
 * run is long enough the sweep is mitered as before, and the union of
 * these pieces would be the same solid.
 *
 * Not taken (the sweep goes on as before): a path with an edge that is not
 * a line or an arc, a sharp corner at an arc, an arc whose axis reaches
 * the profile (a tight turn, `SweepTightTurn.ts`), a profile with a hole
 * or an edge that is not a line or a conic, a path the least turn does
 * not carry, or no run too short.
 * @internal
 */
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { invertMatrix4 } from '../math/PinnedThreeMath';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { extrudeFaceNormal } from './CurvedSurfaceBuilders';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { planExactSweep, planPathStations, profileBasisOf, sweepExact } from './SweepExact';
import { arcTurn, carry, placedProfile, tangent, type Leg } from './SweepTightTurn';
import { revolve, revolveSweepOfDegrees } from './RevolveCompose';
import { WELD_REL } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import { toleranceContext } from '../ToleranceContext';

/**
 * One run carried past a corner (`extension`: its face ids, a closed shell of
 * the swept mesh) and the solid, a mesh of its own, that cuts it down to
 * its side of the corner's miter wedge (`SweepShortRuns.ts`).
 * @internal
 */
export interface CornerFill {
    readonly extension: ReadonlySet<string>;
    readonly cut: HalfEdgeMesh;
}

/** What {@link sweepPastShortRuns} returns. */
interface SweptPieces {
    finalCap: Face | null;
    startCap: Face | null;
    sideFaces: Face[];
    cornerFills: CornerFill[];
}

/** Samples along each curved profile edge: a full circle's sample misses its support by under 0.13% of its radius. */
const CURVE_SAMPLES = 65;

/** `p` moved by the rigid motion that turns `from` onto `to` about `at` (the least turn). */
function turnAbout(at: Vector3, from: Vector3, to: Vector3): Matrix4 {
    const q = new Quaternion().setFromUnitVectors(from, to);
    return new Matrix4().makeTranslation(at.x, at.y, at.z)
        .multiply(new Matrix4().makeRotationFromQuaternion(q))
        .multiply(new Matrix4().makeTranslation(-at.x, -at.y, -at.z));
}

/**
 * How far along `t` the miter plane at a corner (normal `m`) stands from
 * the plane square to `t` there, at a point `r` off the path (square to `t`).
 */
function miterOffset(r: Vector3, m: Vector3, t: Vector3): number {
    return -r.dot(m) / t.dot(m);
}

/** A closed prism, a mesh of its own: the convex polygon `pts` (in a plane square to `along`) extruded by `along`. */
function prism(pts: readonly Vector3[], along: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const verts = pts.map((p) => mesh.addVertex(p.clone()));
    for (let i = 0; i < verts.length; i++) mesh.makeFaceEdge(verts[i], verts[(i + 1) % verts.length], i < verts.length - 1);
    const face = [...mesh.faces.values()][0];
    if (!face) throw new Error('sweepPastShortRuns: a corner\'s cut did not form.');
    extrude(mesh, face, along);
    return mesh;
}

/** `face` extruded by `along` into a closed prism; its top face. */
function extrude(mesh: HalfEdgeMesh, face: Face, along: Vector3): Face | null {
    const sign = Math.sign(extrudeFaceNormal(mesh, face).dot(along)) || 1;
    const base = face.outerLoop!.twin!;
    const out: { topFace?: Face } = {};
    mesh.extrudeFace(face, sign * along.length(), out);
    closeBottomFromNullFaceLoop(mesh, base);
    return out.topFace ?? null;
}

/** The convex polygon `poly` (in the plane of `o`, `e1`, `e2`; 2D coordinates) clipped to `a·x ≤ b`. */
function clip(poly: readonly [number, number][], a: [number, number], b: number): [number, number][] {
    const out: [number, number][] = [];
    for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length];
        const fp = a[0] * p[0] + a[1] * p[1] - b, fq = a[0] * q[0] + a[1] * q[1] - b;
        if (fp <= 0) out.push(p);
        if ((fp < 0 && fq > 0) || (fp > 0 && fq < 0)) {
            const s = fp / (fp - fq);
            out.push([p[0] + s * (q[0] - p[0]), p[1] + s * (q[1] - p[1])]);
        }
    }
    // A corner the line passes through comes out once.
    const scale = Math.max(...out.map(([x, y]) => Math.abs(x) + Math.abs(y)));
    return out.filter(([x, y], i) => {
        const [u, v] = out[(i + 1) % out.length];
        return Math.abs(x - u) + Math.abs(y - v) > TOLERANCES.tangentParallelism * scale;
    });
}

/**
 * Sweep `profileFace` along `path` in pieces when a run of it is too short
 * to miter (see the module), or `null` when this sweep is not one: the
 * caller sweeps it as before.
 * @internal
 */
export function sweepPastShortRuns(mesh: HalfEdgeMesh, profileFace: Face, path: readonly HalfEdge[]): SweptPieces | null {
    if (path.length < 2 || path.some((h) => !h.twin || (h.curve.type !== 'line' && h.curve.type !== 'arc'))) return null;
    if (profileFace.innerLoops.length > 0 || !profileFace.outerLoop) return null;
    const outer = mesh.getFaceHalfEdges(profileFace, 'outer');
    if (outer.some((h) => h.curve.type !== 'line' && h.curve.type !== 'arc' && h.curve.type !== 'ellipse')) return null;
    const stations = planPathStations(path, 'rotation-minimizing');
    const basis = profileBasisOf(mesh, profileFace);
    if (!stations || !basis) return null;
    const closed = stations.closed;

    // The runs (each a line, or an arc turned about its axis), and the
    // profile where each starts: carried along each run, then turned by the
    // least turn at a sharp corner.
    const from = path.map((h) => h.twin!.vertex.position.clone());
    const to = path.map((h) => h.vertex.position.clone());
    let size = 0;
    for (const p of [...from, ...to]) size = Math.max(size, p.distanceTo(from[0]));
    const tol = Math.max(toleranceContext.linear, WELD_REL * size);
    const legs: Leg[] = [];
    for (const [k, h] of path.entries()) {
        const turn = h.curve.type === 'arc' ? arcTurn(h, tol) : null;
        if (h.curve.type === 'arc' && turn === null) return null;
        legs.push({ from: from[k], to: to[k], arc: h.curve.type === 'arc' ? h.curve : null, turn });
    }
    const len = path.map((_, k) => to[k].distanceTo(from[k]));
    const ts = legs.map((l) => tangent(l, 0));
    const te = legs.map((l) => tangent(l, 1));
    const t = ts;
    const n = path.length;
    const next = (k: number) => (k + 1 < n ? k + 1 : closed ? 0 : -1);
    // A corner: a turn off the tangent, or a bend between two lines that
    // moves the profile's rim by more than the linear tolerance, however
    // slight the angle (#1791), so the profile turns and the corner is filled.
    let rim = 0;
    for (const he of outer) {
        const along = he.curve.type === 'line' ? [he.twin!.vertex.position] : sampleHalfEdgeUniform(he, CURVE_SAMPLES, mesh);
        for (const p of along) rim = Math.max(rim, p.distanceTo(basis.centroid));
    }
    const sharp = (k: number) => {
        const j = next(k);
        if (j < 0) return false;
        if (te[k].dot(ts[j]) < 1 - TOLERANCES.tangentParallelism) return true;
        return !legs[k].arc && !legs[j].arc && te[k].clone().cross(ts[j]).length() * rim > tol;
    };
    // A sharp corner is between two lines: an arc joins its neighbors smoothly.
    if (path.some((_, k) => sharp(k) && (legs[k].arc || legs[next(k)].arc))) return null;
    const basisMatrix = new Matrix4().makeBasis(basis.u, basis.v, basis.u.clone().cross(basis.v)).setPosition(basis.centroid);
    const toProfile = invertMatrix4(basisMatrix.clone());
    const frames: Matrix4[] = [stations.start.clone()];
    for (let k = 0; k + 1 < n; k++) {
        const moved = carry(legs[k]).multiply(frames[k]);
        frames.push(sharp(k) ? turnAbout(to[k], te[k], ts[k + 1]).multiply(moved) : moved);
    }
    const placement = frames.map((f) => f.clone().multiply(toProfile));

    // The profile's outline off the path, square to the first run.
    const outline: Vector3[] = [];
    for (const he of outer) {
        outline.push(he.twin!.vertex.position.clone());
        if (he.curve.type !== 'line') outline.push(...sampleHalfEdgeUniform(he, CURVE_SAMPLES, mesh).slice(1, -1));
    }
    const offPath = (k: number) => outline.map((p) => p.clone().applyMatrix4(placement[k]).sub(from[k]));
    const reach = Math.max(...offPath(0).map((r) => r.length()));
    if (!(reach > toleranceContext.linear)) return null;

    // The miter at corner `k` (between run `k` and the next): its normal,
    // and how far it stands from run `j`'s square plane at the corner.
    const miter = (k: number) => t[k].clone().add(t[next(k)]).normalize();
    const endOffset = (k: number, r: Vector3) => (sharp(k) ? miterOffset(r, miter(k), t[k]) : 0);
    const prev = (k: number) => (k > 0 ? k - 1 : closed ? n - 1 : -1);
    const startOffset = (k: number, r: Vector3) => (prev(k) >= 0 && sharp(prev(k)) ? miterOffset(r, miter(prev(k)), t[k]) : 0);
    // How far a sampled support may miss: the miters' slopes times the samples' miss.
    const slack = (k: number) => {
        const slope = (c: number) => (c >= 0 && sharp(c) ? 1 / t[c].dot(miter(c)) : 0);
        return 0.01 * reach * (1 + slope(k) + slope(prev(k)));
    };
    const short = path.some((_, k) => offPath(k).some((r) => len[k] + endOffset(k, r) - startOffset(k, r) <= slack(k)));
    if (!short) return null;
    // An arc whose axis reaches the profile is a tight turn (`SweepTightTurn.ts`), not taken here.
    for (const [k, leg] of legs.entries()) {
        if (!leg.arc) continue;
        const out = from[k].clone().sub(leg.arc.center).normalize();
        if (offPath(k).some((r) => leg.arc!.radius + r.dot(out) <= slack(k))) return null;
    }

    // Every piece's profile is placed before anything is built: run 0
    // moves the profile itself.
    const before = new Set(mesh.faces.keys());
    const placed = path.map((_, k) => (k === 0 ? profileFace : placedProfile(mesh, profileFace, placement[k])));
    const corners = path.map((_, k) => k).filter((k) => sharp(k));
    // At each corner, how far the miter reaches past the square end of the
    // run into it (`beyond`) and before the square start of the run out of
    // it (`before`), and half the shorter run and that reach (`d`).
    const reachOf = new Map<number, { beyond: number; ahead: number; d: number }>();
    for (const k of corners) {
        const j = next(k);
        const beyond = Math.max(0, ...offPath(k).map((r) => -endOffset(k, r)));
        const ahead = Math.max(0, ...offPath(j).map((r) => startOffset(j, r)));
        reachOf.set(k, { beyond, ahead, d: Math.min(len[k], len[j], reach) / 3 });
    }
    // Each corner's two extensions: the profile of the run into it carried
    // on past the corner, and of the run out of it carried back before it,
    // each starting (or ending) `2d` inside its run's prism.
    const extensions = new Map<number, [Face, Face]>();
    for (const k of corners) {
        const j = next(k);
        const { ahead, d } = reachOf.get(k)!;
        const at = (frame: Matrix4, by: Vector3) => placedProfile(mesh, profileFace, new Matrix4().makeTranslation(by.x, by.y, by.z).multiply(frame).multiply(toProfile));
        const into = at(frames[k], t[k].clone().multiplyScalar(len[k] - 2 * d));
        const out = at(frames[j], t[j].clone().multiplyScalar(-(1.25 * ahead + 0.25 * reach)));
        extensions.set(k, [into, out]);
    }

    // The prisms.
    const first = planExactSweep(mesh, profileFace, [path[0]], 'rotation-minimizing', { polygonOnPolyline: true });
    if (!first) throw new Error('sweepPastShortRuns: the first run could not be swept.');
    const run0 = sweepExact(mesh, profileFace, first);
    let finalCap = run0.finalCap;
    for (let k = 1; k < n; k++) {
        const { arc: c, turn } = legs[k];
        if (!c || turn === null) { finalCap = extrude(mesh, placed[k], t[k].clone().multiplyScalar(len[k])); continue; }
        // An arc: the profile revolved about its axis, through its own turn (not clamped to a tool's least).
        const direction = c.normal.clone().normalize().multiplyScalar(Math.sign(turn));
        revolve(mesh, { kind: 'face', face: placed[k] }, { origin: c.center.clone(), direction }, { ...revolveSweepOfDegrees((Math.abs(turn) * 180) / Math.PI), radians: Math.abs(turn) });
        finalCap = null;
    }

    // Each corner's two extensions, and the solids that cut them to the
    // miter's wedge on each side of the miter plane.
    const cornerFills: CornerFill[] = [];
    for (const k of corners) {
        const j = next(k);
        const { beyond, ahead, d } = reachOf.get(k)!;
        const c = to[k];
        const [into, out] = extensions.get(k)!;
        const shell = (face: Face, along: Vector3) => {
            const made = new Set(mesh.faces.keys());
            extrude(mesh, face, along);
            const ids = new Set([...mesh.faces.keys()].filter((id) => !made.has(id)));
            ids.add(face.id);
            return ids;
        };
        const intoIds = shell(into, t[k].clone().multiplyScalar(2 * d + 1.25 * beyond + 0.25 * reach));
        const outIds = shell(out, t[j].clone().multiplyScalar(2 * d + 1.25 * ahead + 0.25 * reach));

        // In the corner's plane (coordinates along run `k` and square to
        // it): past the square plane of run `k` moved back by `d`, before
        // run `j`'s moved on by `d`, and on one side of the miter, within a
        // square holding the extensions.
        const bin = t[k].clone().cross(t[j]).normalize();
        const e1 = t[k], e2 = bin.clone().cross(t[k]);
        const in2 = (v: Vector3): [number, number] => [v.dot(e1), v.dot(e2)];
        const m = in2(miter(k));
        const size = 2 * (1.25 * Math.max(beyond, ahead) + reach + 2 * d);
        let wedge: [number, number][] = [[-size, -size], [size, -size], [size, size], [-size, size]];
        wedge = clip(wedge, [-1, 0], d);
        wedge = clip(wedge, in2(t[j]), d);
        const height = 2 * reach + d;
        const cut = (side: 1 | -1) => {
            const poly = clip(wedge, [side * m[0], side * m[1]], 0);
            const pts = poly.map(([x, y]) => c.clone().addScaledVector(e1, x).addScaledVector(e2, y).addScaledVector(bin, -height));
            return prism(pts, bin.clone().multiplyScalar(2 * height));
        };
        cornerFills.push({ extension: intoIds, cut: cut(1) }, { extension: outIds, cut: cut(-1) });
    }

    const fills = new Set(cornerFills.flatMap((f) => [...f.extension]));
    const startCap = run0.startCap;
    const sideFaces = [...mesh.faces.values()].filter((f) => !before.has(f.id) && f !== startCap && f !== finalCap && !fills.has(f.id));
    return { finalCap: closed ? null : finalCap, startCap: closed ? null : startCap, sideFaces, cornerFills };
}
