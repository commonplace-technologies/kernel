/**
 * Build a DeepCAD sketch-and-extrude sequence with the kernel's verbs
 * (scripts/corpus/worker.ts): each extrude's profile is drawn with lines,
 * arcs and circles in its sketch's plane, the faces of its inner loops are
 * erased, the profile face is pushed to the extrude's depth, and the bodies
 * are combined by the feature's operation with `unite`, `subtract` or
 * `intersect`. OpenCASCADE builds the same sequence the same way, and its
 * measures of the result are the case's reference.
 *
 * A profile's largest loop is its outer one (DeepCAD's JSON marks every
 * loop of an annulus as outer). Extents: one side `extent_one` along the
 * sketch normal; symmetric `extent_one` each way; two sides `extent_one`
 * along and `extent_two` against. Coordinates are multiplied by `scale`.
 */
import { Vector3 } from 'three';
import {
    draw,
    erase,
    intersect,
    offset,
    subtract,
    unite,
} from '@commonplace-technologies/kernel';
import { computeMassProperties, meshVerbContext } from '../../packages/kernel/src/core/kernelApi';
import { kernelQuery } from '../../packages/kernel/src/core/half-edge/KernelQuery';
import { HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

type P = { x: number; y: number; z: number };
type Curve =
    | { type: 'Line3D'; start_point: P; end_point: P }
    | { type: 'Arc3D'; start_point: P; end_point: P; center_point: P; radius: number; reference_vector: P; start_angle: number; end_angle: number }
    | { type: 'Circle3D'; center_point: P; radius: number };
type Loop = { profile_curves: Curve[] };
interface Sketch { type: 'Sketch'; transform: { origin: P; x_axis: P; y_axis: P; z_axis: P }; profiles: Record<string, { loops: Loop[] }> }
interface Extrude {
    type: 'ExtrudeFeature';
    operation: string;
    extent_type: string;
    extent_one: { distance: { value: number } };
    extent_two?: { distance: { value: number } };
    profiles: { profile: string; sketch: string }[];
}
/** A DeepCAD sequence, as its JSON holds it. */
export interface DeepcadJson { entities: Record<string, Sketch | Extrude | { type: string }>; sequence: { entity: string }[] }

/** What a replay built, and what failed on the way (one failure ends it). */
export interface Replay {
    solids: HalfEdgeMesh[];
    extrudes: number;
    built: number;
    failures: string[];
}

class ReplayError extends Error {}

const v = (p: P) => new Vector3(p.x, p.y, p.z);

/**
 * The arc's middle point, in the sketch's frame: the reference vector turned
 * counterclockwise in the sketch plane by the mean of its angles (the curve's
 * points, center and reference vector are in the sketch's frame).
 */
function arcMid(c: Extract<Curve, { type: 'Arc3D' }>): Vector3 {
    const ref = new Vector3(c.reference_vector.x, c.reference_vector.y, 0).normalize();
    const m = (c.start_angle + c.end_angle) / 2;
    const [cos, sin] = [Math.cos(m), Math.sin(m)];
    return new Vector3(c.center_point.x + c.radius * (cos * ref.x - sin * ref.y), c.center_point.y + c.radius * (sin * ref.x + cos * ref.y), 0);
}

/** The loop's box diagonal in its sketch: the largest loop of a profile is its outer one. */
function loopSize(l: Loop): number {
    const pts: Vector3[] = [];
    for (const c of l.profile_curves) {
        if (c.type === 'Circle3D') { const r = new Vector3(c.radius, c.radius, 0); pts.push(v(c.center_point).sub(r), v(c.center_point).add(r)); }
        else { pts.push(v(c.start_point), v(c.end_point)); if (c.type === 'Arc3D') pts.push(arcMid(c)); }
    }
    const lo = new Vector3(Infinity, Infinity, 0), hi = new Vector3(-Infinity, -Infinity, 0);
    for (const p of pts) { lo.min(new Vector3(p.x, p.y, 0)); hi.max(new Vector3(p.x, p.y, 0)); }
    return hi.distanceTo(lo);
}

function extents(e: Extrude): [number, number] {
    const one = e.extent_one.distance.value;
    if (e.extent_type === 'SymmetricFeatureExtentType') return [one, one];
    if (e.extent_type === 'TwoSidesFeatureExtentType') return [one, e.extent_two?.distance.value ?? 0];
    return [one, 0];
}

async function must<T extends { ok: boolean; error?: { code?: string } }>(verb: string, run: Promise<T>): Promise<T> {
    let r: T;
    try { r = await run; } catch (e) { throw new ReplayError(`${verb}/threw: ${String(e instanceof Error ? e.message : e).split('\n')[0]}`); }
    if (!r.ok) throw new ReplayError(`${verb}/refused: ${r.error?.code ?? 'unknown'}`);
    return r;
}

/**
 * One profile's prism: drawn in the sketch's plane moved `down` against its
 * normal, its profile face pushed `up + down` along the normal (against it
 * when that is negative).
 */
async function profileSolid(sk: Sketch, loops: Loop[], up: number, down: number, s: number): Promise<HalfEdgeMesh> {
    const t = sk.transform;
    const x = v(t.x_axis).normalize(), y = v(t.y_axis).normalize(), z = v(t.z_axis).normalize();
    const origin = v(t.origin).multiplyScalar(s).sub(z.clone().multiplyScalar(down * s));
    const world = (p: Vector3): [number, number, number] => {
        const w = origin.clone().addScaledVector(x, p.x * s).addScaledVector(y, p.y * s).addScaledVector(z, p.z * s);
        return [w.x, w.y, w.z];
    };
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    for (const l of [...loops].sort((a, b) => loopSize(b) - loopSize(a))) {
        for (const c of l.profile_curves) {
            if (c.type === 'Line3D') await must('line', draw.line(ctx, { points: [world(v(c.start_point)), world(v(c.end_point))] }));
            else if (c.type === 'Arc3D') await must('arc', draw.arc(ctx, { start: world(v(c.start_point)), through: world(arcMid(c)), end: world(v(c.end_point)) }));
            else await must('circle', draw.circle(ctx, { center: world(v(c.center_point)), radius: c.radius * s, normal: [z.x, z.y, z.z] }));
        }
    }
    // The profile face is the one reaching furthest from its center (its outer loop's); the inner loops' faces go.
    const q = kernelQuery(mesh);
    const reach = (id: string) => {
        const pts = q.face(id)!.outline.map((vid) => new Vector3(...q.position(vid)!));
        const c = pts.reduce((a, p) => a.add(p), new Vector3()).multiplyScalar(1 / Math.max(1, pts.length));
        return Math.max(0, ...pts.map((p) => p.distanceTo(c)));
    };
    const faces = q.faceIds().map((id) => ({ id, r: reach(id) })).sort((a, b) => b.r - a.r);
    if (!faces.length) throw new ReplayError('profile: no face');
    if (faces.length > 1) await must('erase', erase(ctx, { entityIds: faces.slice(1).map((f) => f.id) }));
    const profile = faces[0].id;
    const normal = q.face(profile)?.normal;
    if (!normal) throw new ReplayError('profile: no normal');
    // The face's own normal may face either way: push so the prism grows along z × the depth's sign.
    const depth = (up + down) * s;
    const along = Math.sign(normal[0] * z.x + normal[1] * z.y + normal[2] * z.z) || 1;
    await must('push', offset(ctx, { mode: 'push', faceIds: [profile], distance: Math.abs(depth) * along * Math.sign(depth || 1) }));
    const volume = computeMassProperties(mesh).volume;
    if (!(volume !== null && volume > 0)) throw new ReplayError('push: no solid');
    return mesh;
}

/** A profile's straight edges, as keys that ignore their direction (in the sketch's frame). */
function lineKeys(sk: Sketch, profile: string): Set<string> {
    const key = (p: P) => `${p.x.toPrecision(9)},${p.y.toPrecision(9)}`;
    const out = new Set<string>();
    for (const l of sk.profiles[profile].loops) {
        for (const c of l.profile_curves) {
            if (c.type !== 'Line3D') continue;
            const [a, b] = [key(c.start_point), key(c.end_point)].sort();
            out.add(`${a}|${b}`);
        }
    }
    return out;
}

/**
 * The extrude's profiles in the order they are joined: each next one shares
 * an edge of its sketch with one already joined, when one does. Joined in
 * the JSON's order, two prisms that touch along an edge only make a body
 * between joins that the whole feature never has.
 */
function joinOrder(json: DeepcadJson, profiles: Extrude['profiles']): Extrude['profiles'] {
    const keys = profiles.map((pr) => lineKeys(json.entities[pr.sketch] as Sketch, pr.profile));
    const left = profiles.map((_, i) => i);
    const done: number[] = [];
    const shares = (i: number) => done.some((j) => profiles[j].sketch === profiles[i].sketch && [...keys[i]].some((k) => keys[j].has(k)));
    while (left.length) {
        const at = done.length ? Math.max(0, left.findIndex(shares)) : 0;
        done.push(left.splice(at, 1)[0]);
    }
    return done.map((i) => profiles[i]);
}

const COMBINE = { join: unite, cut: subtract, intersect } as const;

async function combine(kind: keyof typeof COMBINE, a: HalfEdgeMesh, b: HalfEdgeMesh): Promise<HalfEdgeMesh> {
    await must(`combine-${kind}`, COMBINE[kind](meshVerbContext(a), { other: b }));
    if (a.faces.size === 0) throw new ReplayError(`combine-${kind}: empty result`);
    return a;
}

/** Replay `json`, scaled by `scale`. */
export async function replayDeepcad(json: DeepcadJson, scale: number): Promise<Replay> {
    const out: Replay = { solids: [], extrudes: 0, built: 0, failures: [] };
    let body: HalfEdgeMesh | null = null;
    for (const step of json.sequence) {
        const e = json.entities[step.entity];
        if (e.type !== 'ExtrudeFeature') continue;
        const ex = e as Extrude;
        out.extrudes++;
        try {
            const [up, down] = extents(ex);
            let made: HalfEdgeMesh | null = null;
            for (const pr of joinOrder(json, ex.profiles)) {
                const sk = json.entities[pr.sketch] as Sketch;
                const solid = await profileSolid(sk, sk.profiles[pr.profile].loops, up, down, scale);
                made = made === null ? solid : await combine('join', made, solid);
            }
            if (made === null) continue;
            const op = ex.operation === 'CutFeatureOperation' ? 'cut' : ex.operation === 'IntersectFeatureOperation' ? 'intersect' : 'join';
            body = body === null ? made : await combine(op, body, made);
            out.built++;
        } catch (err) {
            if (!(err instanceof ReplayError)) throw err;
            out.failures.push(err.message);
            // The sequence cannot go on without this body: what is built so far is the result.
            break;
        }
    }
    if (body) out.solids.push(body);
    return out;
}
