/**
 * Small helpers the bench cases share: a fresh model, a flat profile face
 * from a closed polyline, and a face revolved about an axis. Each case file
 * still reads as a caller's use of the kernel.
 * @internal
 */
import { transformEntities, draw, erase, fillet, intersect, loft, offset, revolve, subtract, sweep, unite, type MeshVerbContext } from '@commonplace-technologies/kernel';
import { Matrix4 } from '@commonplace-technologies/kernel/math';
import { ok } from './refuse';
import { computeMassProperties, meshVerbContext } from '../../packages/kernel/src/core/kernelApi';
import { HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

export type P3 = [number, number, number];

export interface Model { mesh: HalfEdgeMesh; ctx: MeshVerbContext }

export function model(): Model {
    const mesh = new HalfEdgeMesh();
    return { mesh, ctx: meshVerbContext(mesh) };
}

/** The face a closed, flat polyline through `points` makes in a fresh model. */
export async function profile(points: P3[]): Promise<Model & { faceId: string }> {
    const m = model();
    ok('draw the profile', await draw.line(m.ctx, { points, closed: true }));
    const faces = [...m.mesh.faces.keys()];
    if (faces.length !== 1) throw new Error(`the profile made ${faces.length} faces`);
    return { ...m, faceId: faces[0] };
}

/** `points` (a closed flat profile) revolved `degrees` about the line from `from` to `to`. */
export async function revolved(points: P3[], from: P3, to: P3, degrees: number): Promise<HalfEdgeMesh> {
    const m = await profile(points);
    ok('revolve', await revolve(m.ctx, { profile: { kind: 'face', faceId: m.faceId }, axis: { from, to }, degrees }));
    return m.mesh;
}

/** A block between corners `min` and `max`. */
export async function box(min: P3, max: P3): Promise<Model> {
    const m = model();
    const [x0, y0, z0] = min, [x1, y1, z1] = max;
    ok('cuboid', await draw.cuboid(m.ctx, { base: { kind: 'rectangle', corners: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]] }, height: z1 - z0 }));
    return m;
}

const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: P3) => Math.hypot(...a);
const scale = (a: P3, s: number): P3 => [a[0] * s, a[1] * s, a[2] * s];
const add = (a: P3, b: P3): P3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** A unit vector square to `d`. */
function across(d: P3): P3 {
    const c = cross(d, Math.abs(d[0]) < 0.9 * len(d) ? [1, 0, 0] : [0, 1, 0]);
    return scale(c, 1 / len(c));
}

/** A solid cylinder of `radius` whose axis runs from `from` to `to`. */
export async function cylinder(from: P3, to: P3, radius: number): Promise<Model> {
    const m = model();
    const axis = sub(to, from);
    ok('cuboid', await draw.cuboid(m.ctx, {
        base: { kind: 'sector', center: from, rim: add(from, scale(across(axis), radius)), normal: axis, sweepDegrees: 360 },
        height: len(axis),
    }));
    return m;
}

/**
 * A ball of `radius` about `center`: a half circle revolved about a line
 * through the center, along `poles` (default z), so the ball's two poles
 * lie on that line.
 */
export async function ball(center: P3, radius: number, poles: P3 = [0, 0, 1]): Promise<Model> {
    const m = model();
    const p = scale(poles, 1 / len(poles));
    const arc = ok<{ edgeIds: string[] }>('arc', await draw.arcCenterRadius(m.ctx, { center, start: add(center, scale(p, -radius)), sweepDegrees: 180, normal: across(p) }));
    ok('revolve', await revolve(m.ctx, { profile: { kind: 'wire', edgeIds: arc.edgeIds }, axis: { from: center, to: add(center, p) }, degrees: 360 }));
    return m;
}

/** A solid cone (or frustum) about the z axis: radius `r0` at z = `z0` narrowing to `r1` at z = `z1`. */
export async function cone(r0: number, z0: number, r1: number, z1: number): Promise<Model> {
    const pts: P3[] = r1 > 0 ? [[0, 0, z0], [r0, 0, z0], [r1, 0, z1], [0, 0, z1]] : [[0, 0, z0], [r0, 0, z0], [0, 0, z1]];
    const m = await profile(pts);
    ok('revolve', await revolve(m.ctx, { profile: { kind: 'face', faceId: m.faceId }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 }));
    return m;
}

/** `m` with every face moved by `matrix`, as one move. */
export async function moved(m: Model, matrix: Matrix4): Promise<Model> {
    ok('move', await transformEntities(m.ctx, { entityIds: [...m.mesh.faces.keys()], matrix }));
    return m;
}

/** A torus about the line through `center` along `axis`: tube `r` about a middle circle of radius `R`. */
export async function torus(center: P3, axis: P3, R: number, r: number): Promise<Model> {
    const m = model();
    const u = across(axis);
    const n = cross(axis, u);
    ok('circle', await draw.circle(m.ctx, { center: add(center, scale(u, R)), radius: r, normal: scale(n, 1 / len(n)) }));
    const faceId = [...m.mesh.faces.keys()][0];
    ok('revolve', await revolve(m.ctx, { profile: { kind: 'face', faceId }, axis: { from: center, to: add(center, axis) }, degrees: 360 }));
    return m;
}

/** A prism: the flat outline `points` raised `height` along the right-hand normal of its winding. */
export async function prism(points: P3[], height: number): Promise<Model> {
    let area: P3 = [0, 0, 0];
    for (let i = 0; i < points.length; i++) area = add(area, cross(points[i], points[(i + 1) % points.length]));
    const want = scale(area, 1 / len(area));
    for (const distance of [height, -height]) {
        const m = await profile(points);
        ok('push', await offset(m.ctx, { mode: 'push', faceIds: [m.faceId], distance }));
        const base = points[0][0] * want[0] + points[0][1] * want[1] + points[0][2] * want[2];
        if ([...m.mesh.vertices.values()].every((v) => v.position.x * want[0] + v.position.y * want[1] + v.position.z * want[2] > base - 1e-9)) return m;
    }
    throw new Error('neither push went the way of the outline\'s normal');
}

type Op = 'unite' | 'subtract' | 'intersect';
/** `a` replaced by `a` op `b`, as one verb. */
export async function combine(a: Model, op: Op, b: Model): Promise<Model> {
    const verb = op === 'unite' ? unite : op === 'subtract' ? subtract : intersect;
    ok(op, await verb(a.ctx, { other: b.mesh }));
    return a;
}

/**
 * The faces a fresh model holds after `draw` (which draws a closed outline
 * and lines across it): each face's id and the mean of its corners.
 */
export function facesOf(m: Model): { id: string; center: P3 }[] {
    return [...m.mesh.faces.keys()].map((id) => {
        const c = computeMassProperties(m.mesh, { faceIds: [id] }).areaCentroid ?? [NaN, NaN, NaN];
        return { id, center: [c[0], c[1], c[2]] as P3 };
    });
}

/**
 * Keep the face of `m` whose area lies on the +x side of the z axis (the
 * other half is erased, as a user deletes it) and revolve it a full turn
 * about z.
 */
export async function turnPlusXHalf(m: Model): Promise<Model> {
    const faces = facesOf(m);
    const half = faces.filter((f) => f.center[0] > 1e-9);
    if (half.length !== 1) throw new Error(`${half.length} faces on the +x side`);
    const rest = faces.filter((f) => f !== half[0]).map((f) => f.id);
    if (rest.length) ok('erase the other half', await erase(m.ctx, { entityIds: rest }));
    ok('revolve', await revolve(m.ctx, { profile: { kind: 'face', faceId: half[0].id }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 }));
    return m;
}

/** The id of the face a draw call just made: the one face of `m` not in `before`. */
export function newFace(m: Model, before: ReadonlySet<string>): string {
    const made = [...m.mesh.faces.keys()].filter((id) => !before.has(id));
    if (made.length !== 1) throw new Error(`the draw made ${made.length} faces`);
    return made[0];
}

/** Loft between faces drawn by `source` and `target` (each a function that draws one face into the model). */
export async function loftBetween(source: (m: Model) => Promise<unknown>, targets: ((m: Model) => Promise<unknown>)[], railEdgeIds?: string[]): Promise<Model> {
    const m = model();
    let before = new Set(m.mesh.faces.keys());
    await source(m);
    const sourceFaceId = newFace(m, before);
    const targetFaceIds: string[] = [];
    for (const t of targets) {
        before = new Set(m.mesh.faces.keys());
        await t(m);
        targetFaceIds.push(newFace(m, before));
    }
    ok('loft', await loft(m.ctx, { sourceFaceId, targetFaceIds, railEdgeIds }));
    return m;
}

/** A closed polyline face drawer. */
export const polygon = (points: P3[]) => async (m: Model) => ok('draw', await draw.line(m.ctx, { points, closed: true }));
/** A circle face drawer. */
export const circleFace = (center: P3, radius: number, normal: P3) => async (m: Model) => ok('circle', await draw.circle(m.ctx, { center, radius, normal }));

/**
 * Sweep the face `drawProfile` draws along the wire `drawPath` draws (its
 * edges, in a fresh model), as a user picks a profile and a path.
 */
export async function sweepAlong(drawProfile: (m: Model) => Promise<unknown>, drawPath: (m: Model) => Promise<{ edgeIds?: string[]; halfEdgeIds?: string[] }>, orientation?: 'follow' | 'keep'): Promise<Model> {
    const m = model();
    const before = new Set(m.mesh.faces.keys());
    await drawProfile(m);
    const profileFaceId = newFace(m, before);
    const path = await drawPath(m);
    const pathEdgeIds = path.edgeIds ?? path.halfEdgeIds ?? [];
    ok('sweep', await sweep(m.ctx, { profileFaceId, pathEdgeIds }, { orientation }));
    return m;
}

/** The one face of `m` whose area centroid is within 1e-6 of `at`, as a user clicks a face. */
export function faceAt(m: Model, at: P3): string {
    const hit = facesOf(m).filter((f) => Math.hypot(f.center[0] - at[0], f.center[1] - at[1], f.center[2] - at[2]) < 1e-6);
    if (hit.length !== 1) throw new Error(`${hit.length} faces centered at ${at.join(', ')}`);
    return hit[0].id;
}

/** Push the faces of `m` centered at `at` by `distance` along their fronts, one Offset. */
export async function pushFaces(m: Model, at: P3[], distance: number): Promise<Model> {
    ok('push', await offset(m.ctx, { mode: 'push', faceIds: at.map((p) => faceAt(m, p)), distance }));
    return m;
}

/**
 * The id of a half-edge of `m` on the straight line through `a` and `b`,
 * with both ends between them: the longest such edge. An earlier fillet may
 * have trimmed the edge's ends, so they need not be `a` and `b` themselves.
 */
export function edgeBetween(m: Model, a: P3, b: P3, tol = 1e-6): string {
    const d = sub(b, a), L = len(d);
    const along = (p: { x: number; y: number; z: number }) => {
        const v = sub([p.x, p.y, p.z], a);
        const t = (v[0] * d[0] + v[1] * d[1] + v[2] * d[2]) / (L * L);
        return len(cross(v, d)) / L < tol && t > -tol && t < 1 + tol ? t : NaN;
    };
    let best: string | undefined, bestLen = 0;
    for (const [id, h] of m.mesh.halfEdges) {
        const t = h.twin;
        if (!t || h.curve.type !== 'line') continue;
        const s0 = along(h.vertex.position), s1 = along(t.vertex.position);
        if (Number.isNaN(s0) || Number.isNaN(s1) || Math.abs(s1 - s0) * L <= bestLen) continue;
        best = id;
        bestLen = Math.abs(s1 - s0) * L;
    }
    if (!best) throw new Error(`no edge on the line from (${a.join(', ')}) to (${b.join(', ')})`);
    return best;
}

/** Each straight edge `[a, b]` of `m` rounded to `radius`, one fillet after another. */
export async function filletEdges(m: Model, edges: [P3, P3][], radius: number): Promise<Model> {
    for (const [a, b] of edges) {
        ok(`fillet (${a.join(', ')})–(${b.join(', ')})`, await fillet(m.ctx, { kind: 'edge', edgeId: edgeBetween(m, a, b), radius }));
    }
    return m;
}


/** The solid bounded by the flat faces `faces` (each a closed polygon), drawn one after another. */
export async function polyhedron(faces: P3[][]): Promise<Model> {
    const m = model();
    for (const f of faces) ok('draw a face', await draw.line(m.ctx, { points: f, closed: true }));
    return m;
}

/**
 * The slab of points p with `d` ≤ p·n ≤ `d` + `size` and within `size` of
 * the line along n through the origin: a block standing in for the half
 * space p·n ≥ `d` around a part smaller than `size`.
 */
export async function halfSpace(normal: P3, d: number, size = 100): Promise<Model> {
    const n = scale(normal, 1 / len(normal));
    const u = across(n), v = cross(n, u);
    const m = await box([-size, -size, 0], [size, size, size]);
    const o = scale(n, d);
    return moved(m, new Matrix4().set(
        u[0], v[0], n[0], o[0],
        u[1], v[1], n[1], o[1],
        u[2], v[2], n[2], o[2],
        0, 0, 0, 1,
    ));
}
