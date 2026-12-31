/**
 * Swept disks built: each a circle (or a ring) swept along its directrix
 * with the kernel's path sweep, its straight pieces and arcs drawn as the
 * kernel's own lines and arcs, so a bend comes out as the exact surface it
 * is. A disk the sweep refuses (a directrix that closes, or turns tighter
 * than the disk is wide) is reported with the sweep's reason.
 * @internal
 */
import { meshVerbContext } from '@commonplace-technologies/kernel/step-support';
import { meshDifference, meshUnion } from '@commonplace-technologies/kernel/step-support';
import { meshUnionOfParts } from '@commonplace-technologies/kernel/step-support';
import { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { arcInRadians, drawCenterRadiusArc } from '@commonplace-technologies/kernel/step-support';
import { drawCircle } from '@commonplace-technologies/kernel/step-support';
import { drawPolyline } from '@commonplace-technologies/kernel/step-support';
import { cuboid } from '@commonplace-technologies/kernel/step-support';
import { pathSweep, pathSweepPlaced } from '@commonplace-technologies/kernel/step-support';
import { Matrix4, Vector3 } from '@commonplace-technologies/kernel/step-support';
import { placeMeshForCompose } from '@commonplace-technologies/kernel/step-support';
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import { revolveVerb } from '@commonplace-technologies/kernel/step-support';
import type { IfcTurned } from './ifcCsg';
import { ANGULAR_RESOLUTION, APPROXIMATION_REL, RESOLUTION_REL } from '@commonplace-technologies/kernel/step-support';
import { cross, dot, unit, type V3 } from './ifcModel';
import type { AreaSweep, PathPiece3, SweptDisk } from './ifcSweptDisk';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { maxOf } from '@commonplace-technologies/kernel/step-support';

/**
 * What {@link buildSweptDisks} made: one mesh holding every disk built,
 * and why each disk not built was refused.
 * @internal
 */
export interface SweptDisksBuilt {
    mesh: HalfEdgeMesh | null;
    refused: string[];
}

/** The direction a directrix leaves its first point. */
function startTangent(p: PathPiece3): V3 {
    if (!p.arc) return unit([p.to[0] - p.from[0], p.to[1] - p.from[1], p.to[2] - p.from[2]]);
    const r: V3 = [p.from[0] - p.arc.center[0], p.from[1] - p.arc.center[1], p.from[2] - p.arc.center[2]];
    return unit(cross(p.arc.normal, r));
}

/** Each piece of `path` drawn into `ctx`'s mesh as the kernel's own line or arc; or the reason one was not. */
async function drawPath(ctx: ReturnType<typeof meshVerbContext>, path: readonly PathPiece3[]): Promise<string | null> {
    for (const p of path) {
        const drawn = p.arc
            ? await drawCenterRadiusArc(ctx, arcInRadians({ center: p.arc.center, start: p.from, normal: p.arc.normal, sweep: p.arc.sweep }))
            : await drawPolyline(ctx, { points: [p.from, p.to] });
        if (!drawn.ok) return drawn.error?.code ?? 'refused';
    }
    return null;
}

/** Every edge of `mesh` with no face on either side, each named once by one of its halves. */
function wireEdges(mesh: HalfEdgeMesh): string[] {
    const edges = new Map<string, string>();
    for (const h of mesh.halfEdges.values()) {
        const twin = h.twin;
        if (h.face || !twin || twin.face) continue;
        const key = h.id < twin.id ? h.id : twin.id;
        if (!edges.has(key)) edges.set(key, h.id);
    }
    return [...edges.values()];
}

/** A closed loop filled as one face and turned by `degrees` about `axis`, in a mesh of its own; or the reason it was not made. */
async function turnLoop(loop: readonly PathPiece3[], axis: IfcTurned['axis'], degrees: number): Promise<HalfEdgeMesh | string> {
    // The arc verb draws less than a whole turn, and the revolve takes a face with three corners or more: a whole
    // circle is drawn as its two halves, and a loop of fewer than three pieces has its arcs halved again.
    let pieces = loop.flatMap((p) => (p.arc && p.arc.sweep > Math.PI ? halves(p) : [p]));
    while (pieces.length < 3 && pieces.some((p) => p.arc)) pieces = pieces.flatMap((p) => (p.arc ? halves(p) : [p]));
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const drawn = await drawPath(ctx, pieces);
    if (drawn) return `the profile was not drawn (${drawn})`;
    const faces = [...mesh.faces.keys()];
    if (faces.length !== 1) return 'the profile was not drawn as one face';
    const turned = await revolveVerb(ctx, { profile: { kind: 'face', faceId: faces[0] }, axis, degrees });
    if (!turned.ok) return `the revolve refused it (${turned.error?.code ?? 'refused'})`;
    return mesh;
}

/** A revolved profile: its outer loop turned, and each hole turned and cut from it by the exact Boolean. */
async function turnProfile(outer: readonly PathPiece3[], holes: readonly PathPiece3[][], axis: IfcTurned['axis'], degrees: number): Promise<HalfEdgeMesh | string> {
    let mesh = await turnLoop(outer, axis, degrees);
    if (typeof mesh === 'string') return mesh;
    for (const h of holes) {
        const hole = await turnLoop(h, axis, degrees);
        if (typeof hole === 'string') return `the hole: ${hole}`;
        const cut = meshDifference(mesh, hole, { exactFirst: true, refitCurvedFaces: true });
        if (!cut.ok) return `a hole was not cut (${cut.reason})`;
        mesh = cut.mesh;
    }
    return mesh;
}

/** A meridian turned a whole turn about its axis, in a mesh of its own; or the reason it was not made. */
async function turnMeridian(t: IfcTurned): Promise<HalfEdgeMesh | string> {
    if (t.face) return turnProfile(t.turn, t.face.holes, t.axis, t.face.degrees);
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const drawn = await drawPath(ctx, t.turn);
    if (drawn) return `the meridian was not drawn (${drawn})`;
    const turned = await revolveVerb(ctx, { profile: { kind: 'wire', edgeIds: wireEdges(mesh) }, axis: t.axis, degrees: 360 });
    if (!turned.ok) return `the revolve refused it (${turned.error?.code ?? 'refused'})`;
    return mesh;
}

/**
 * A disk of `radius` turned a whole turn about a whole-circle directrix's
 * axis: a torus, by the kernel's revolve. The disk is drawn as three arcs
 * of a third of a turn each (the revolve takes a face with corners).
 */
async function turnDisk(radius: number, ring: PathPiece3): Promise<HalfEdgeMesh | string> {
    const { center, normal } = ring.arc!;
    const at = ring.from;
    const out = unit([at[0] - center[0], at[1] - center[1], at[2] - center[2]]);
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    // The disk lies in the plane of `out` and `normal`, about `at`; its arcs turn about the circle's tangent.
    const tangent = cross(normal, out);
    const third = (2 * Math.PI) / 3;
    const corner = (k: number): V3 => {
        const r = turned(out, tangent, k * third);
        return [at[0] + radius * r[0], at[1] + radius * r[1], at[2] + radius * r[2]];
    };
    for (let k = 0; k < 3; k++) {
        const drawn = await drawCenterRadiusArc(ctx, arcInRadians({ center: at, start: corner(k), normal: tangent, sweep: third }));
        if (!drawn.ok) return `the disk was not drawn (${drawn.error?.code ?? 'refused'})`;
    }
    const faces = [...mesh.faces.keys()];
    if (faces.length !== 1) return 'the disk was not drawn as one face';
    const made = await revolveVerb(ctx, { profile: { kind: 'face', faceId: faces[0] }, axis: { from: center, to: [center[0] + normal[0], center[1] + normal[1], center[2] + normal[2]] }, degrees: 360 });
    if (!made.ok) return `the revolve refused it (${made.error?.code ?? 'refused'})`;
    return mesh;
}

/** The direction a piece leaves its start, and the direction it reaches its end. */
function tangents(p: PathPiece3): [V3, V3] {
    if (!p.arc) { const d = unit([p.to[0] - p.from[0], p.to[1] - p.from[1], p.to[2] - p.from[2]]); return [d, d]; }
    const { center, normal } = p.arc;
    return [
        unit(cross(normal, [p.from[0] - center[0], p.from[1] - center[1], p.from[2] - center[2]])),
        unit(cross(normal, [p.to[0] - center[0], p.to[1] - center[1], p.to[2] - center[2]])),
    ];
}

/** Each joint (the index of the piece after it) where the directrix turns a corner, a closed one's closing joint (0) included. */
function kinksOf(path: readonly PathPiece3[]): number[] {
    const out: number[] = [];
    const ring = closes(path);
    for (let k = ring ? 0 : 1; k < path.length; k++) {
        const prev = path[(k - 1 + path.length) % path.length];
        // The path sweep miters a corner between two straight pieces itself.
        if (!prev.arc && !path[k].arc) continue;
        const before = tangents(prev)[1], after = tangents(path[k])[0];
        if (libm.acos(Math.min(1, Math.max(-1, dot(before, after)))) > ANGULAR_RESOLUTION) out.push(k);
    }
    return out;
}

/**
 * A disk swept along a directrix with corners, mitered: the directrix is cut
 * into its smooth runs at each corner, each run is swept with its ends
 * carried straight on past the corner, cut back to the plane that halves
 * the corner (square to the sum of the two directions there), and the runs
 * are joined by the exact Boolean's union. Each joint is then the ellipse
 * where the two round bars meet in that plane: the solid a disk swept
 * through the corner without turning makes.
 */
async function sweepMitered(radius: number, path: readonly PathPiece3[], kinks: number[]): Promise<HalfEdgeMesh | string> {
    // A closed directrix is run from its first corner round to it, so every run is open.
    const ring = closes(path);
    const start = ring ? kinks[0] : 0;
    const pieces = ring ? [...path.slice(start), ...path.slice(0, start)] : [...path];
    const cuts = kinks.map((k) => (k - start + path.length) % path.length).filter((k) => k > 0).sort((a, b) => a - b);
    const bounds = [0, ...cuts, pieces.length];
    const runs: PathPiece3[][] = [];
    for (let i = 0; i + 1 < bounds.length; i++) runs.push(pieces.slice(bounds[i], bounds[i + 1]));
    // A ring with one corner is one run from that corner round to it: cut in three where it runs smoothly, so no
    // piece meets itself; the pieces meet at those two cuts on one disk each and need no miter there. Three, not
    // two: the corner's miter is joined first (the last piece onto the first), and the middle piece then closes
    // the ring across its two disks. Two halves would meet at the miter and a disk in one union, which the exact
    // Boolean refuses (the faceted fallback then takes about 30 s).
    const smooth = new Set<number>();
    let order = runs.map((_, i) => i);
    if (ring && runs.length === 1) {
        runs.splice(0, 1, ...cutInThree(runs[0]));
        smooth.add(0).add(1);
        order = [2, 0, 1];
    }
    // The joints between runs: after run i (the last joining back to the first when closed).
    const joints = runs.map((_, i) => i).filter((i) => (ring || i + 1 < runs.length) && !smooth.has(i));
    const miter = joints.map((i) => {
        const a = runs[i], b = runs[(i + 1) % runs.length];
        const ta = tangents(a[a.length - 1])[1], tb = tangents(b[0])[0];
        const turn = libm.acos(Math.min(1, Math.max(-1, dot(ta, tb))));
        if (Math.PI - turn < ANGULAR_RESOLUTION) return null;
        const n = unit([ta[0] + tb[0], ta[1] + tb[1], ta[2] + tb[2]]);
        // How far each bar must run on past the corner to reach the plane at its far side, with room to spare.
        const reach = radius * libm.tan(turn / 2) * 1.5 + radius * 0.5;
        return { at: a[a.length - 1].to, ta, tb, n, reach, after: i };
    });
    if (miter.some((m) => m === null)) return 'the directrix turns straight back on itself at a corner';
    const built: HalfEdgeMesh[] = [];
    for (let i = 0; i < runs.length; i++) {
        let run = runs[i];
        const into = miter.find((m) => m!.after === (i - 1 + runs.length) % runs.length && (ring || i > 0));
        const out = miter.find((m) => m!.after === i);
        if (into) { const { at, tb, reach } = into; run = [{ from: [at[0] - tb[0] * reach, at[1] - tb[1] * reach, at[2] - tb[2] * reach], to: run[0].from }, ...run]; }
        if (out) { const { at, ta, reach } = out; run = [...run, { from: run[run.length - 1].to, to: [at[0] + ta[0] * reach, at[1] + ta[1] * reach, at[2] + ta[2] * reach] }]; }
        let mesh = await sweepOpen(radius, run);
        if (typeof mesh === 'string') return mesh;
        // Cut back to each corner's plane: past it on the way out, before it on the way in.
        for (const [m, side] of [[out, 1], [into, -1]] as const) {
            if (!m) continue;
            const box = await halfSpaceBox(m.at, [m.n[0] * side, m.n[1] * side, m.n[2] * side], 2 * (radius + m.reach));
            if (typeof box === 'string') return box;
            const cut = meshDifference(mesh, box, { exactFirst: true, refitCurvedFaces: true });
            if (!cut.ok) return `a corner was not mitered (${cut.reason})`;
            mesh = cut.mesh;
        }
        built.push(mesh);
    }
    let joined = built[order[0]];
    for (const m of order.slice(1).map((i) => built[i])) {
        const u = meshUnion(joined, m, { exactFirst: true, refitCurvedFaces: true });
        if (!u.ok) return `the runs were not joined at a corner (${u.reason})`;
        joined = u.mesh;
    }
    return joined;
}

/**
 * A smooth run cut in three where it runs smoothly: at the middle of two of
 * its pieces, or, of one piece alone, at a quarter and a half of it.
 */
function cutInThree(run: readonly PathPiece3[]): [PathPiece3[], PathPiece3[], PathPiece3[]] {
    if (run.length === 1) {
        const [a, rest] = halves(run[0]);
        const [b, c] = halves(rest);
        return [[a], [b], [c]];
    }
    const j = Math.floor(run.length / 2), k = j - 1;
    const [kA, kB] = halves(run[k]);
    const [jA, jB] = halves(run[j]);
    return [[...run.slice(0, k), kA], [kB, ...run.slice(k + 1, j), jA], [jB, ...run.slice(j + 1)]];
}

/** A box standing on the plane through `at` square to the unit `n`, `size` on a side and as tall, on `n`'s side. */
async function halfSpaceBox(at: V3, n: V3, size: number): Promise<HalfEdgeMesh | string> {
    const u = unit(Math.abs(n[0]) < 0.9 ? cross(n, [1, 0, 0]) : cross(n, [0, 1, 0]));
    const v = cross(n, u);
    const h = size / 2;
    const corner = (a: number, b: number): [number, number, number] => [at[0] + u[0] * a + v[0] * b, at[1] + u[1] * a + v[1] * b, at[2] + u[2] * a + v[2] * b];
    const mesh = new HalfEdgeMesh();
    // (c1 − c0) × (c3 − c0) = u × v = n: the box rises on n's side.
    const made = await cuboid(meshVerbContext(mesh), { base: { kind: 'rectangle', corners: [corner(-h, -h), corner(h, -h), corner(h, h), corner(-h, h)] }, height: size });
    if (!made.ok) return `a corner's cutting box was not made (${made.error?.code ?? 'refused'})`;
    return mesh;
}

/** `v` turned by `t` about the unit `n` (Rodrigues' rotation formula). */
function turned(v: V3, n: V3, t: number): V3 {
    const c = libm.cos(t), s = libm.sin(t), d = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
    const x = cross(n, v);
    return [v[0] * c + x[0] * s + n[0] * d * (1 - c), v[1] * c + x[1] * s + n[1] * d * (1 - c), v[2] * c + x[2] * s + n[2] * d * (1 - c)];
}

/**
 * A piece cut in two at its middle: a straight piece at its midpoint, an arc at half its turn.
 * @internal
 */
export function halves(p: PathPiece3): [PathPiece3, PathPiece3] {
    if (!p.arc) {
        const m: V3 = [(p.from[0] + p.to[0]) / 2, (p.from[1] + p.to[1]) / 2, (p.from[2] + p.to[2]) / 2];
        return [{ from: p.from, to: m }, { from: m, to: p.to }];
    }
    const { center, normal, sweep } = p.arc;
    const r = turned([p.from[0] - center[0], p.from[1] - center[1], p.from[2] - center[2]], normal, sweep / 2);
    const m: V3 = [center[0] + r[0], center[1] + r[1], center[2] + r[2]];
    return [{ from: p.from, to: m, arc: { center, normal, sweep: sweep / 2 } }, { from: m, to: p.to, arc: { center, normal, sweep: sweep / 2 } }];
}

/**
 * A closed directrix as two open halves that meet end to end at both
 * ends: its first piece and the piece about halfway round are each cut
 * at their middle (a whole circle is first cut in two), so each seam is
 * in the middle of a straight run or of an arc, where the directrix runs
 * smoothly and the two halves' end disks are one disk.
 */
function splitClosed(path: readonly PathPiece3[]): [PathPiece3[], PathPiece3[]] {
    const all = path.length === 1 ? halves(path[0]) : [...path];
    const j = Math.floor(all.length / 2);
    const [a, b] = halves(all[0]);
    const [c, d] = halves(all[j]);
    return [[b, ...all.slice(1, j), c], [d, ...all.slice(j + 1), a]];
}

/** Whether a directrix ends where it starts. */
function closes(path: readonly PathPiece3[]): boolean {
    const a = path[0].from, b = path[path.length - 1].to;
    return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/**
 * A circle of `radius` swept along `path`, in a mesh of its own; or the
 * reason it was not made. A closed directrix is swept as its two halves
 * ({@link splitClosed}) joined by the exact Boolean's union, which takes
 * away the two disks where they meet.
 */
async function sweepCircle(radius: number, path: PathPiece3[]): Promise<HalfEdgeMesh | string> {
    const kinks = kinksOf(path);
    if (kinks.length) return sweepMitered(radius, path, kinks);
    if (!closes(path)) return sweepOpen(radius, path);
    if (path.length === 1 && path[0].arc) return turnDisk(radius, path[0]);
    const [first, second] = splitClosed(path);
    const a = await sweepOpen(radius, first);
    if (typeof a === 'string') return a;
    const b = await sweepOpen(radius, second);
    if (typeof b === 'string') return b;
    const joined = meshUnion(a, b, { exactFirst: true, refitCurvedFaces: true });
    if (!joined.ok) return `the two halves of the ring were not joined (${joined.reason})`;
    return joined.mesh;
}

/** A circle of `radius` swept along an open `path`, in a mesh of its own; or the reason it was not made. */
async function sweepOpen(radius: number, path: PathPiece3[]): Promise<HalfEdgeMesh | string> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const circle = await drawCircle(ctx, { center: path[0].from, radius, normal: startTangent(path[0]) });
    if (!circle.ok) return `the disk was not drawn (${circle.error?.code ?? 'refused'})`;
    const profile = [...mesh.faces.keys()];
    if (profile.length !== 1) return 'the disk was not drawn as one face';
    const drawn = await drawPath(ctx, path);
    if (drawn) return `the directrix was not drawn (${drawn})`;
    // The directrix: every edge with no face on either side.
    const swept = await pathSweep(ctx, { profileFaceId: profile[0], pathEdgeIds: wireEdges(mesh) });
    if (!swept.ok) return `the sweep refused it (${swept.error?.code ?? 'refused'})`;
    return mesh;
}

/** A sweep read in the IR's units, with every length times `k`. */
function inMeters<T extends SweptDisk | IfcTurned | AreaSweep>(d: T, k: number): T {
    const at = (q: V3): V3 => [q[0] * k, q[1] * k, q[2] * k];
    const run = (path: readonly PathPiece3[]): PathPiece3[] => path.map((p) => ({ from: at(p.from), to: at(p.to), ...(p.arc ? { arc: { ...p.arc, center: at(p.arc.center) } } : {}) }));
    if ('area' in d) return { ...d, area: { outer: run(d.area.outer), holes: d.area.holes.map(run) }, path: run(d.path) };
    if ('turn' in d) return { ...d, turn: run(d.turn), axis: { from: at(d.axis.from), to: at(d.axis.to) }, ...(d.face ? { face: { ...d.face, holes: d.face.holes.map(run) } } : {}) };
    return { ...d, radius: d.radius * k, inner: d.inner * k, path: run(d.path) };
}

/**
 * A closed loop filled as one face and swept along an open `path` by the
 * kernel's path sweep (the profile turns with the path and does not roll),
 * in a mesh of its own; or the reason it was not made.
 */
async function sweepLoop(loop: readonly PathPiece3[], path: readonly PathPiece3[]): Promise<HalfEdgeMesh | string> {
    let pieces = loop.flatMap((p) => (p.arc && p.arc.sweep > Math.PI ? halves(p) : [p]));
    while (pieces.length < 3 && pieces.some((p) => p.arc)) pieces = pieces.flatMap((p) => (p.arc ? halves(p) : [p]));
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const drawn = await drawPath(ctx, pieces);
    if (drawn) return `the profile was not drawn (${drawn})`;
    const faces = [...mesh.faces.keys()];
    if (faces.length !== 1) return 'the profile was not drawn as one face';
    const along = await drawPath(ctx, path);
    if (along) return `the directrix was not drawn (${along})`;
    // Swept where it stands: the station frame at the start is the identity
    // whatever its up (square to the tangent), and is then carried by the
    // least turn, as the entity carries the profile.
    const t = startTangent(path[0]);
    const v = new Vector3(...t);
    const near = Math.abs(t[0]) < Math.abs(t[1]) ? (Math.abs(t[0]) < Math.abs(t[2]) ? [1, 0, 0] : [0, 0, 1]) : (Math.abs(t[1]) < Math.abs(t[2]) ? [0, 1, 0] : [0, 0, 1]);
    const up = new Vector3(...(near as V3)).sub(v.clone().multiplyScalar(dot(near as V3, t))).normalize();
    const right = up.clone().cross(v);
    const placed = { basis: { centroid: new Vector3(...path[0].from), u: right, v: up.clone() }, up };
    const swept = await pathSweepPlaced(ctx, { profileFaceId: faces[0], pathEdgeIds: wireEdges(mesh) }, placed);
    if (!swept.ok) return `the sweep refused it (${swept.error?.code ?? 'refused'})`;
    return mesh;
}

/** A loop swept along `path`; a closed path as its two halves (the profile carried to each half's start) joined. */
async function sweepLoopAlong(loop: readonly PathPiece3[], path: PathPiece3[]): Promise<HalfEdgeMesh | string> {
    if (!closes(path)) return sweepLoop(loop, path);
    const [first, second] = splitClosed(path);
    const a = await sweepLoop(carried(loop, path, first[0]), first);
    if (typeof a === 'string') return a;
    const b = await sweepLoop(carried(loop, path, second[0]), second);
    if (typeof b === 'string') return b;
    const joined = meshUnion(a, b, { exactFirst: true, refitCurvedFaces: true });
    if (!joined.ok) return `the two halves were not joined (${joined.reason})`;
    return joined.mesh;
}

/** The angle, in [0, 2π), that turns `from` to `to` about the axis through `center` along the unit `normal`. */
function turnTo(center: V3, normal: V3, from: V3, to: V3): number {
    const r0: V3 = [from[0] - center[0], from[1] - center[1], from[2] - center[2]];
    const r1: V3 = [to[0] - center[0], to[1] - center[1], to[2] - center[2]];
    const a = libm.atan2(dot(cross(r0, r1), normal), dot(r0, r1));
    return a < 0 ? a + 2 * Math.PI : a;
}

/**
 * The profile `loop`, set where `path` starts, carried along it without
 * rolling to where the piece `at` (half of one of its pieces, or one of
 * them) starts: along a line moved, along an arc turned about its axis,
 * at a corner turned by the least turn.
 */
function carried(loop: readonly PathPiece3[], path: readonly PathPiece3[], at: PathPiece3): PathPiece3[] {
    let pts = loop;
    const move = (f: (q: V3) => V3, g: (n: V3) => V3) => { pts = pts.map((p) => ({ from: f(p.from), to: f(p.to), ...(p.arc ? { arc: { ...p.arc, center: f(p.arc.center), normal: g(p.arc.normal) } } : {}) })); };
    const about = (o: V3, axis: V3, angle: number) => (q: V3): V3 => { const r = turned([q[0] - o[0], q[1] - o[1], q[2] - o[2]], axis, angle); return [o[0] + r[0], o[1] + r[1], o[2] + r[2]]; };
    let prev = tangents(path[0])[0];
    for (const p of path) {
        const [ts, te] = tangents(p);
        const ax = cross(prev, ts), sin = hypot3(ax[0], ax[1], ax[2]);
        if (sin > ANGULAR_RESOLUTION) { const k = unit(ax), ang = libm.atan2(sin, dot(prev, ts)); move(about(p.from, k, ang), (n) => turned(n, k, ang)); }
        const same = (a: V3, b: V3) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
        if (same(p.from, at.from)) return [...pts];
        // Within this piece: the half that starts inside it.
        const reach = p.arc && at.arc && same(at.arc.center, p.arc.center) ? turnTo(p.arc.center, p.arc.normal, p.from, at.from) : null;
        if (p.arc && reach !== null && reach > 0 && reach < p.arc.sweep) {
            move(about(p.arc.center, p.arc.normal, reach), (n) => turned(n, p.arc!.normal, reach));
            return [...pts];
        }
        if (!p.arc && !at.arc && Math.abs(dot(unit([at.from[0] - p.from[0], at.from[1] - p.from[1], at.from[2] - p.from[2]]), ts) - 1) < ANGULAR_RESOLUTION) {
            const d: V3 = [at.from[0] - p.from[0], at.from[1] - p.from[1], at.from[2] - p.from[2]];
            if (hypot3(d[0], d[1], d[2]) < hypot3(p.to[0] - p.from[0], p.to[1] - p.from[1], p.to[2] - p.from[2])) { move((q) => [q[0] + d[0], q[1] + d[1], q[2] + d[2]], (n) => n); return [...pts]; }
        }
        const d: V3 = [p.to[0] - p.from[0], p.to[1] - p.from[1], p.to[2] - p.from[2]];
        if (p.arc) move(about(p.arc.center, p.arc.normal, p.arc.sweep), (n) => turned(n, p.arc!.normal, p.arc!.sweep));
        else move((q) => [q[0] + d[0], q[1] + d[1], q[2] + d[2]], (n) => n);
        prev = te;
    }
    return [...pts];
}

/** An area swept along its directrix, its holes swept and cut out; or the reason it was not made. */
async function sweepArea(d: AreaSweep): Promise<HalfEdgeMesh | string> {
    let mesh = await sweepLoopAlong(d.area.outer, d.path);
    if (typeof mesh === 'string') return mesh;
    for (const h of d.area.holes) {
        const hole = await sweepLoopAlong(h, d.path);
        if (typeof hole === 'string') return `the hole: ${hole}`;
        const cut = meshDifference(mesh, hole, { exactFirst: true, refitCurvedFaces: true });
        if (!cut.ok) return `a hole was not cut (${cut.reason})`;
        mesh = cut.mesh;
    }
    return mesh;
}

/**
 * Each swept disk as a solid: the circle swept along the directrix, and a
 * hollow one's inner circle swept the same way and cut from it with the
 * exact Boolean. Each turned meridian (a cone, a sphere) as the solid its
 * whole turn makes.
 * @internal
 */
export async function buildSweptDisks(read: readonly (SweptDisk | IfcTurned | AreaSweep)[], metersPerUnit = 1, built0?: SweptDiskMemo): Promise<SweptDisksBuilt> {
    // Read in the IR's units; built in meters, as the IR's own bodies are.
    const disks = metersPerUnit === 1 ? read : read.map((d) => inMeters(d, metersPerUnit));
    const built: HalfEdgeMesh[] = [];
    const refused: string[] = [];
    for (const d of disks) {
        if ('area' in d) {
            try {
                const made = await sweepArea(d);
                if (typeof made === 'string') refused.push(`${d.what}: ${made}`);
                else built.push(made);
            } catch (e) {
                refused.push(`${d.what}: the sweep failed (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`);
            }
            continue;
        }
        if ('turn' in d) {
            try {
                const made = await turnMeridian(d);
                if (typeof made === 'string') refused.push(`${d.what}: ${made}`);
                else built.push(made);
            } catch (e) {
                refused.push(`${d.what}: the revolve failed (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`);
            }
            continue;
        }
        // A bar placed again (one shape mapped to every bar of a cage): built once, the copies moved there.
        const own = built0 ? diskFrame(d) : null;
        const before = own ? built0!.get(own.key) : undefined;
        const made = before
            ? typeof before.made === 'string' ? before.made : placeMeshForCompose(before.made, own!.frame.clone().multiply(before.frame.clone().invert()))
            : await sweepDisk(d);
        if (own && !before) built0!.set(own.key, { made, frame: own.frame });
        if (typeof made === 'string') refused.push(made);
        else built.push(own && !before ? placeMeshForCompose(made, new Matrix4()) : made); // the kept one stays as built
    }
    const mesh = built.length ? meshUnionOfParts(built[0], built.slice(1)) : null;
    return { mesh, refused };
}

/**
 * Swept disks built so far, by their shape in their own frame (see {@link diskFrame}).
 * @internal
 */
export type SweptDiskMemo = Map<string, { made: HalfEdgeMesh | string; frame: Matrix4 }>;

/** A swept disk as a solid, or why not. */
async function sweepDisk(d: SweptDisk): Promise<HalfEdgeMesh | string> {
    try {
        const outer = await sweepCircle(d.radius, d.path);
        if (typeof outer === 'string') return `IfcSweptDiskSolid: ${outer}`;
        if (d.inner <= 0) return outer;
        const inner = await sweepCircle(d.inner, d.path);
        if (typeof inner === 'string') return `IfcSweptDiskSolid: the inner ${inner.replace(/^the /, '')}`;
        const cut = meshDifference(outer, inner, { exactFirst: true, refitCurvedFaces: true });
        return cut.ok ? cut.mesh : `IfcSweptDiskSolid: the hollow was not cut (${cut.reason})`;
    } catch (e) {
        return `IfcSweptDiskSolid: the sweep failed (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`;
    }
}

/**
 * A frame the disk carries with it: at its first point, the first axis
 * along its first piece, the second toward the first point off that line,
 * so two disks one rigid motion apart have the same shape in their own
 * frames. `key` is that shape, rounded far below the linear tolerance;
 * null for a disk all on one line (or that closes on its first piece).
 */
function diskFrame(d: SweptDisk): { key: string; frame: Matrix4 } | null {
    const o = d.path[0].from;
    const pts = d.path.flatMap((p) => [p.from, p.to, ...(p.arc ? [p.arc.center] : [])]);
    const size = Math.max(maxOf(pts.map((p) => hypot3(p[0] - o[0], p[1] - o[1], p[2] - o[2]))), d.radius);
    const sub = (p: V3): V3 => [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
    const first = sub(d.path[0].to);
    if (hypot3(...first) <= size * APPROXIMATION_REL) return null;
    const e1 = unit(first);
    let e2: V3 | null = null;
    for (const p of pts) {
        const v = sub(p), a = dot(v, e1);
        const w: V3 = [v[0] - a * e1[0], v[1] - a * e1[1], v[2] - a * e1[2]];
        if (hypot3(...w) > size * APPROXIMATION_REL) { e2 = unit(w); break; }
    }
    if (!e2) return null;
    const e3 = cross(e1, e2);
    const q = size * RESOLUTION_REL;
    const at = (v: V3) => [dot(v, e1), dot(v, e2), dot(v, e3)].map((x) => Math.round(x / q)).join(',');
    const turn = (v: V3) => [dot(v, e1), dot(v, e2), dot(v, e3)].map((x) => Math.round(x / ANGULAR_RESOLUTION)).join(',');
    const key = [Math.round(d.radius / q), Math.round(d.inner / q), ...d.path.map((p) =>
        `${at(sub(p.from))};${at(sub(p.to))}${p.arc ? `;${at(sub(p.arc.center))};${turn(p.arc.normal)};${Math.round(p.arc.sweep / ANGULAR_RESOLUTION)}` : ''}`)].join('|');
    const frame = new Matrix4().makeBasis(new Vector3(...e1), new Vector3(...e2), new Vector3(...e3)).setPosition(o[0], o[1], o[2]);
    return { key, frame };
}
