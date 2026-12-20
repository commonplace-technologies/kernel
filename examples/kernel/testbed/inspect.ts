/**
 * What the Inspector shows, read through the public read side only
 * (`kernelQuery`). Each block carries the call that produced it, as a
 * developer would write it, so the Inspector teaches `QUERY.md` by
 * example. No DOM: the run worker answers with it, and Node tests it.
 */
import { kernelQuery, validate, type HalfEdgeMesh, type Model } from '@commonplace-technologies/kernel';

/** A model the run showed: a `Model`, or a mesh as earlier scripts give it. */
type Shown = Model | HalfEdgeMesh;

type Point3 = readonly [number, number, number];

/** What the page asks about one shown mesh (by its index in the run's `show` order). */
export type InspectRequest =
    | { kind: 'mesh'; mesh: number }
    | { kind: 'face' | 'edge' | 'vertex'; mesh: number; id: string }
    /**
     * A click: a ray from the camera. `gap` is the edge pick's reach at
     * depth 0 and `gapPerDepth` how it grows with depth (perspective), so
     * an edge within a few pixels of the cursor is picked at any distance.
     */
    | { kind: 'pick'; mesh?: number; origin: Point3; direction: Point3; gap: number; gapPerDepth: number };

export interface InspectBlock {
    /** The read, as code: `kernelQuery(panel).face('f-12')`. */
    call: string;
    value: unknown;
}

export interface Inspection {
    mesh: number;
    /** What is inspected: the mesh itself, or one entity. */
    entity: { kind: 'mesh' } | { kind: 'face' | 'edge' | 'vertex'; id: string };
    title: string;
    blocks: InspectBlock[];
}

/** A JavaScript name for the label, for the calls the Inspector prints. */
const variable = (label: string): string => {
    const name = label.replace(/[^A-Za-z0-9_$]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : '')).replace(/^[^A-Za-z_$]+/, '');
    return name === '' ? 'mesh' : name;
};
const quote = (s: string): string => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

function inspectMesh(mesh: Shown, index: number, label: string): Inspection {
    const q = kernelQuery(mesh);
    const v = `kernelQuery(${variable(label)})`;
    const problems = validate(mesh).problems;
    return {
        mesh: index, entity: { kind: 'mesh' }, title: label,
        blocks: [
            { call: `${v}.counts()`, value: q.counts() },
            { call: `${v}.bodies()`, value: q.bodies().map((b) => ({ closed: b.closed, faces: b.faceIds.length, edges: b.edgeIds.length, vertices: b.vertexIds.length })) },
            { call: `${v}.massProperties()`, value: q.massProperties() },
            { call: `validate(${variable(label)}).problems`, value: problems.map((p) => p.message) },
        ],
    };
}

function inspectFace(mesh: Shown, index: number, label: string, id: string, at?: Point3): Inspection | null {
    const q = kernelQuery(mesh);
    const face = q.face(id);
    if (!face) return null;
    const v = `kernelQuery(${variable(label)})`;
    const blocks: InspectBlock[] = [
        { call: `${v}.face(${quote(id)})`, value: face },
        { call: `${v}.neighborsOfFace(${quote(id)})`, value: q.neighborsOfFace(id) },
    ];
    if (at) blocks.push({ call: `${v}.tangentPlane(${quote(id)}, [${at.map((n) => +n.toPrecision(6)).join(', ')}])`, value: q.tangentPlane(id, [...at]) });
    blocks.push({ call: `${v}.faceSurface(${quote(id)})`, value: q.faceSurface(id) });
    const developed = q.develop(id);
    blocks.push({
        call: `${v}.develop(${quote(id)})`,
        value: developed === null ? null : summarizeDevelop(developed),
    });
    return { mesh: index, entity: { kind: 'face', id }, title: `Face ${id}`, blocks };
}

/** `develop`'s answer without its outline coordinates, which are long and say little in a list. */
function summarizeDevelop(developed: unknown): unknown {
    if (developed === null || typeof developed !== 'object') return developed;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(developed)) {
        out[key] = Array.isArray(value) && value.length > 8 ? `${value.length} items` : value;
    }
    return out;
}

function inspectEdge(mesh: Shown, index: number, label: string, id: string): Inspection | null {
    const q = kernelQuery(mesh);
    const edge = q.edge(id);
    if (!edge) return null;
    const v = `kernelQuery(${variable(label)})`;
    return {
        mesh: index, entity: { kind: 'edge', id: edge.id }, title: `Edge ${edge.id}`,
        blocks: [
            { call: `${v}.edge(${quote(id)})`, value: edge },
            { call: `${v}.edgeLength(${quote(id)})`, value: q.edgeLength(id) },
            { call: `${v}.edgeCurve(${quote(id)})`, value: q.edgeCurve(id) },
        ],
    };
}

function inspectVertex(mesh: Shown, index: number, label: string, id: string): Inspection | null {
    const q = kernelQuery(mesh);
    const vertex = q.vertex(id);
    if (!vertex) return null;
    const v = `kernelQuery(${variable(label)})`;
    return {
        mesh: index, entity: { kind: 'vertex', id }, title: `Vertex ${id}`,
        blocks: [
            { call: `${v}.vertex(${quote(id)})`, value: vertex },
            { call: `${v}.vertexRing(${quote(id)})`, value: q.vertexRing(id) },
        ],
    };
}

const distance = (a: Point3, b: Point3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The nearest entity on the ray across every shown mesh: an edge within reach beats the face behind it, a corner beats its edge. */
function pick(meshes: readonly Shown[], labels: readonly string[], request: Extract<InspectRequest, { kind: 'pick' }>): Inspection | null {
    let best: { mesh: number; kind: 'face' | 'edge' | 'vertex'; id: string; depth: number; point: Point3 } | null = null;
    meshes.forEach((mesh, index) => {
        if (request.mesh !== undefined && request.mesh !== index) return;
        const q = kernelQuery(mesh);
        const origin = [...request.origin] as [number, number, number];
        const direction = [...request.direction] as [number, number, number];
        const face = q.pickFace(origin, direction);
        const reach = (depth: number): number => request.gap + request.gapPerDepth * depth;
        const edge = q.pickEdge(origin, direction, reach(face?.distance ?? 0) || reach(1));
        let hit: typeof best = null;
        if (edge && (!face || edge.distance <= face.distance + reach(face.distance))) {
            hit = { mesh: index, kind: 'edge', id: edge.edgeId, depth: edge.distance, point: edge.point };
            const record = q.edge(edge.edgeId);
            for (const end of [record?.start, record?.end]) {
                const p = end ? q.position(end) : null;
                if (end && p && distance(p, edge.point) <= reach(edge.distance)) hit = { ...hit, kind: 'vertex', id: end };
            }
        } else if (face) {
            hit = { mesh: index, kind: 'face', id: face.faceId, depth: face.distance, point: face.point };
        }
        if (hit && (!best || hit.depth < best.depth)) best = hit;
    });
    if (!best) return null;
    const b = best as { mesh: number; kind: 'face' | 'edge' | 'vertex'; id: string; point: Point3 };
    return inspect(meshes, labels, b.kind === 'face'
        ? { kind: 'face', mesh: b.mesh, id: b.id, at: b.point }
        : { kind: b.kind, mesh: b.mesh, id: b.id });
}

/** Answer `request` about the run's shown meshes; `null` when it names nothing that is there (an id an edit retired). */
export function inspect(
    meshes: readonly Shown[],
    labels: readonly string[],
    request: InspectRequest | { kind: 'face'; mesh: number; id: string; at: Point3 },
): Inspection | null {
    if (request.kind === 'pick') return pick(meshes, labels, request);
    const mesh = meshes[request.mesh];
    if (!mesh) return null;
    const label = labels[request.mesh] ?? `mesh ${request.mesh + 1}`;
    switch (request.kind) {
        case 'mesh': return inspectMesh(mesh, request.mesh, label);
        case 'face': return inspectFace(mesh, request.mesh, label, request.id, 'at' in request ? request.at : undefined);
        case 'edge': return inspectEdge(mesh, request.mesh, label, request.id);
        case 'vertex': return inspectVertex(mesh, request.mesh, label, request.id);
    }
}
