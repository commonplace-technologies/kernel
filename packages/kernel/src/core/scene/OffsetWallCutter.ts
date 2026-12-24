/**
 * A pocket cutter whose sides are the host's own walls.
 *
 * A flat face pushed into its solid is carved with a prism on its outline
 * ({@link carvePocketIntoSolid}). Where the walls beside the face lean off
 * the push, the prism's sides lean with them (`leaningWallFarCorners`), each
 * side in its wall's plane. A mesh read from triangles (an STL) has no single
 * plane per side: the wall beside each edge of a long outline is its own
 * triangle or quad, each leaning its own way by about 1e-4 rad. A flat side
 * through the edge then misses the wall's far corner by more than the
 * composer's weld, and the exact Boolean refuses the carve (Thingi10K 43932,
 * 1519470).
 *
 * Where the composer takes that prism all the same, it leaves the wall
 * standing as a shell as thin as the miss. So this cutter, which takes the
 * walls themselves, goes before a prism whose sides miss a wall
 * ({@link wallsMissPrism}), and after one the composer refuses. Its start cap is the face; its
 * sides, down to where the walls end, are copies of the host's wall faces,
 * so they lie on the host bit for bit; below the walls each side runs
 * straight down the push to a flat far cap. Where an edge of the outline has
 * no wall (a chamfer, a facet that runs on sideways), the side is straight
 * from the outline down.
 */
import { Vector3 } from '../math/linear';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { newEntityId } from '../half-edge/EntityId';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { getPlanarityRel } from '../half-edge/useExactTopology';
import * as libm from '../math/fdlibm';

/** A face loop as vertex keys; each key to the next is an edge. */
type Loop = string[];

/**
 * The cutter for pushing flat `face` by `travel` (negative: into its solid)
 * along unit `nn`, its sides the walls beside the face that run along the
 * push within a fold; `null` when there are none, when they end below the
 * far cap, or when the cutter they would make is not a simple closed solid.
 * @internal
 */
export function wallFollowingCutter(host: HalfEdgeMesh, face: Face, nn: Vector3, travel: number): HalfEdgeMesh | null {
    if (!(travel < 0) || !face.outerLoop) return null;
    const outline = host.getFaceHalfEdges(face, 'outer');
    if (outline.length < 3 || outline.some(curved)) return null;
    const top = outline[0].vertex.position.dot(nn);
    const depthOf = (p: Vector3) => p.dot(nn) - top; // 0 on the face, `travel` on the far cap
    const weld = activeWeldTolerance();
    const fold = libm.sin(getPlanarityRel());
    const reach = fold * -travel + weld; // how far a wall may stray from the outline, seen down the push
    const ring = outline.map((h) => flat(h.vertex.position, nn));

    const isWall = (w: Face): boolean => {
        if (w === face || w.innerLoops.length > 0 || !w.outerLoop) return false;
        const m = flatFaceNormal(host, w);
        if (!m || Math.abs(m.clone().normalize().dot(nn)) >= fold) return false;
        const loop = host.getFaceHalfEdges(w, 'outer');
        if (loop.some(curved)) return false;
        return loop.every((h) => {
            const d = depthOf(h.vertex.position);
            return d <= weld && d > travel + weld && distanceToRing(flat(h.vertex.position, nn), ring) <= reach;
        });
    };

    // The walls: every wall face reached from the outline through wall faces.
    const band = new Set<Face>();
    const queue: Face[] = [];
    for (const h of outline) {
        const w = h.twin?.face;
        if (w && !band.has(w) && isWall(w)) { band.add(w); queue.push(w); }
    }
    if (band.size === 0) return null;
    while (queue.length > 0) {
        const w = queue.pop()!;
        for (const h of host.getFaceHalfEdges(w, 'outer')) {
            const x = h.twin?.face;
            if (x && !band.has(x) && isWall(x)) { band.add(x); queue.push(x); }
        }
    }

    // The rim the walls end on: every half-edge of the face or a wall whose other side is neither.
    const region = new Set<Face>([face, ...band]);
    const rimFrom = new Map<Vertex, HalfEdge>();
    for (const f of region) {
        for (const h of host.getFaceHalfEdges(f, 'outer')) {
            if (h.twin?.face && region.has(h.twin.face)) continue;
            const from = h.twin?.vertex;
            if (!from || rimFrom.has(from)) return null; // the rim touches itself
            rimFrom.set(from, h);
        }
    }
    const rim: HalfEdge[] = [];
    let h = rimFrom.values().next().value as HalfEdge;
    while (rim.length <= rimFrom.size) {
        rim.push(h);
        const next = rimFrom.get(h.vertex);
        if (!next) return null;
        if (next === rim[0]) break;
        h = next;
    }
    if (rim.length !== rimFrom.size) return null; // more than one rim: a hole, or walls that close on themselves

    const positions = new Map<string, Vector3>();
    const keyOf = (v: Vertex) => { positions.set(v.id, v.position); return v.id; };
    const loops: Loop[] = [];
    for (const f of region) loops.push(host.getFaceHalfEdges(f, 'outer').map((e) => keyOf(e.vertex)));

    // Below the rim, straight down the push to the far cap. A rim edge that
    // itself runs along the push within a fold (where a wall meets a chamfer
    // or a facet) has no side of its own: its line, carried on to the far
    // cap, is where the sides on either side of it meet.
    const n = rim.length;
    const tail = (i: number) => rim[i].twin!.vertex;
    const head = (i: number) => rim[i].vertex;
    const along = rim.map((e) => {
        const [a, b] = [e.twin!.vertex.position, e.vertex.position];
        return flat(a, nn).distanceTo(flat(b, nn)) <= fold * Math.abs(depthOf(a) - depthOf(b)) + weld;
    });
    if (along.every(Boolean)) return null;
    for (let i = 0; i < n; i++) if (along[i] && along[(i + 1) % n]) return null;
    const far = new Map<Vertex, string>();
    const farOf = (v: Vertex): string => {
        let key = far.get(v);
        if (!key) {
            key = `far:${v.id}`;
            positions.set(key, v.position.clone().addScaledVector(nn, travel - depthOf(v.position)));
            far.set(v, key);
        }
        return key;
    };
    const lowerAt = new Map<Vertex, Vertex>(); // the upper end of an along edge → its lower end
    for (let i = 0; i < n; i++) {
        if (!along[i]) continue;
        const [x, y] = [tail(i), head(i)];
        const [upper, lower] = depthOf(x.position) >= depthOf(y.position) ? [x, y] : [y, x];
        const [du, dl] = [depthOf(upper.position), depthOf(lower.position)];
        if (!(du - dl > weld)) return null; // flat along the face: not a run down the push
        const key = `far:${upper.id}`;
        positions.set(key, upper.position.clone().lerp(lower.position, (travel - du) / (dl - du)));
        far.set(upper, key);
        far.set(lower, key);
        lowerAt.set(upper, lower);
    }
    const lowerEnds = new Set(lowerAt.values());
    for (let i = 0; i < n; i++) {
        if (along[i]) continue;
        const [a, b] = [tail(i), head(i)];
        const [fa, fb] = [farOf(a), farOf(b)];
        // The lower end of an along edge at a corner lies on the line from the corner to its far corner.
        const insA = lowerAt.get(a) && tail((i - 1 + n) % n) === lowerAt.get(a) ? [keyOf(lowerAt.get(a)!)] : [];
        const insB = lowerAt.get(b) && head((i + 1) % n) === lowerAt.get(b) ? [keyOf(lowerAt.get(b)!)] : [];
        if (![a, b].some((v) => lowerAt.has(v) || lowerEnds.has(v))) {
            loops.push([keyOf(b), keyOf(a), fa, fb]); // a flat quad: both far corners straight under
        } else {
            loops.push([keyOf(b), keyOf(a), ...insA, fa], [keyOf(b), fa, fb, ...insB]);
        }
    }
    const cap: Loop = [];
    for (let i = n - 1; i >= 0; i--) {
        const k = farOf(head(i));
        if (cap[cap.length - 1] !== k) cap.push(k);
    }
    if (cap[0] === cap[cap.length - 1]) cap.pop();
    if (cap.length < 3) return null;
    loops.push(cap);

    // The far cap, seen down the push, is a simple polygon wound as the face.
    const capRing = cap.map((k) => flat(positions.get(k)!, nn));
    const faceArea = signedArea(ring, nn);
    const capArea = -signedArea(capRing, nn);
    if (!(Math.sign(capArea) === Math.sign(faceArea) && Math.abs(capArea) > Math.abs(faceArea) / 2 && Math.abs(capArea) < Math.abs(faceArea) * 2)) return null;
    if (selfCrosses(capRing, nn)) return null;
    return closedMesh(loops, positions);
}

/**
 * Whether a corner of the walls `cutter` ({@link wallFollowingCutter}) is made
 * of lies off the sides of `prism`, the cutter on the outline of the same push
 * by `travel` along unit `nn`, by more than the weld. Each corner is measured
 * against the prism's section at its own depth.
 * @internal
 */
export function wallsMissPrism(cutter: HalfEdgeMesh, prism: HalfEdgeMesh, nn: Vector3, travel: number): boolean {
    const weld = activeWeldTolerance();
    const top = Math.max(...[...prism.vertices.values()].map((v) => v.position.dot(nn)));
    const sides = [...prism.faces.values()].map((f) => prism.getFaceVertices(f).map((v) => v.position));
    const sections = new Map<number, [Vector3, Vector3][]>(); // walls end at a few depths, many corners at each
    const sectionAt = (level: number): [Vector3, Vector3][] => {
        const known = sections.get(level);
        if (known) return known;
        const cut: [Vector3, Vector3][] = [];
        for (const side of sides) {
            const ends: Vector3[] = [];
            side.forEach((a, i) => {
                const b = side[(i + 1) % side.length];
                const [da, db] = [a.dot(nn) - level, b.dot(nn) - level];
                if (da > 0 !== db > 0) ends.push(a.clone().lerp(b, da / (da - db)));
            });
            if (ends.length === 2) cut.push([ends[0], ends[1]]);
        }
        sections.set(level, cut);
        return cut;
    };
    for (const { position } of cutter.vertices.values()) {
        const level = position.dot(nn);
        if (level > top - weld || level < top + travel + weld) continue; // on a cap
        if (!sectionAt(level).some(([a, b]) => distanceToRing(position, [a, b]) <= weld)) return true;
    }
    return false;
}

function curved(h: HalfEdge): boolean {
    return !!h.curve && h.curve.type !== 'line';
}

/** `p` with its part along `nn` taken out. */
function flat(p: Vector3, nn: Vector3): Vector3 {
    return p.clone().addScaledVector(nn, -p.dot(nn));
}

function distanceToRing(p: Vector3, ring: readonly Vector3[]): number {
    let best = Infinity;
    for (let i = 0; i < ring.length; i++) {
        const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
        const ab = b.clone().sub(a);
        const t = Math.max(0, Math.min(1, ab.lengthSq() > 0 ? p.clone().sub(a).dot(ab) / ab.lengthSq() : 0));
        best = Math.min(best, a.clone().addScaledVector(ab, t).distanceTo(p));
    }
    return best;
}

/** Twice the signed area of a flat ring, positive when it winds about `nn`. */
function signedArea(ring: readonly Vector3[], nn: Vector3): number {
    const s = new Vector3();
    for (let i = 0; i < ring.length; i++) s.add(ring[i].clone().cross(ring[(i + 1) % ring.length]));
    return s.dot(nn);
}

/** Whether two edges of a flat ring that are not neighbors cross or touch. */
function selfCrosses(ring: readonly Vector3[], nn: Vector3): boolean {
    const u = Math.abs(nn.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const e1 = u.clone().addScaledVector(nn, -u.dot(nn)).normalize();
    const e2 = nn.clone().cross(e1);
    const pts = ring.map((p) => [p.dot(e1), p.dot(e2)] as const);
    const m = pts.length;
    const orient = (a: readonly number[], b: readonly number[], c: readonly number[]) =>
        Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    for (let i = 0; i < m; i++) {
        const [a, b] = [pts[i], pts[(i + 1) % m]];
        const [lo, hi] = [[Math.min(a[0], b[0]), Math.min(a[1], b[1])], [Math.max(a[0], b[0]), Math.max(a[1], b[1])]];
        for (let j = i + 2; j < m; j++) {
            if (i === 0 && j === m - 1) continue;
            const [c, d] = [pts[j], pts[(j + 1) % m]];
            if (Math.max(c[0], d[0]) < lo[0] || Math.min(c[0], d[0]) > hi[0] || Math.max(c[1], d[1]) < lo[1] || Math.min(c[1], d[1]) > hi[1]) continue;
            if (orient(a, b, c) * orient(a, b, d) <= 0 && orient(c, d, a) * orient(c, d, b) <= 0) return true;
        }
    }
    return false;
}

/** The closed mesh on `loops`, each edge in exactly one loop each way; `null` when it is not one. */
function closedMesh(loops: readonly Loop[], positions: ReadonlyMap<string, Vector3>): HalfEdgeMesh | null {
    const ids = new Map<string, string>();
    for (const loop of loops) for (const k of loop) if (!ids.has(k)) ids.set(k, newEntityId());
    const edges = new Map<string, { id: string; vertex: string; twin: string; next: string; prev: string; face: string }>();
    const faces: { id: string; outerLoop: string; innerLoops: string[] }[] = [];
    const outgoing = new Map<string, string>();
    for (const loop of loops) {
        if (loop.length < 3 || new Set(loop).size !== loop.length) return null;
        const faceId = newEntityId();
        const here = loop.map((k, i) => {
            const to = loop[(i + 1) % loop.length];
            const key = `${k}>${to}`;
            if (edges.has(key)) return null;
            const e = { id: newEntityId(), vertex: ids.get(to)!, twin: '', next: '', prev: '', face: faceId };
            edges.set(key, e);
            outgoing.set(k, e.id);
            return e;
        });
        if (here.some((e) => !e)) return null;
        here.forEach((e, i) => {
            e!.next = here[(i + 1) % here.length]!.id;
            e!.prev = here[(i - 1 + here.length) % here.length]!.id;
        });
        faces.push({ id: faceId, outerLoop: here[0]!.id, innerLoops: [] });
    }
    for (const [key, e] of edges) {
        const [from, to] = key.split('>');
        const twin = edges.get(`${to}>${from}`);
        if (!twin) return null;
        e.twin = twin.id;
    }
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON({
        vertices: [...ids].map(([k, id]) => {
            const p = positions.get(k)!;
            return { id, position: [p.x, p.y, p.z], halfEdge: outgoing.get(k)! };
        }),
        halfEdges: [...edges.values()],
        faces,
    });
    return mesh;
}
