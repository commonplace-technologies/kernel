export type EdgeKind = 'hard' | 'soft' | 'valley' | 'mountain' | 'wire';
export const EDGE_KINDS: readonly EdgeKind[] = ['hard', 'soft', 'valley', 'mountain', 'wire'];
export interface DisplayEdges {
    readonly positions: Float32Array;
    readonly kinds: Uint8Array;
    readonly entity?: Uint32Array;
    readonly edgeIds?: readonly string[];
}
export interface DisplayFaces {
    readonly positions: Float32Array;
    readonly normals?: Float32Array;
    readonly indices: Uint32Array;
    readonly entity?: Uint32Array;
    readonly faceIds?: readonly string[];
    readonly colors?: readonly string[];
    readonly rgb?: Float32Array;
}
export interface DisplayBody {
    readonly id: string;
    readonly faces?: DisplayFaces;
    readonly edges?: DisplayEdges;
    readonly edgeLift?: number;
}
export type DisplayList = readonly DisplayBody[];
export interface DisplayHit {
    readonly body: string;
    readonly kind: 'face' | 'edge';
    readonly id?: string;
    readonly point: readonly [
        number,
        number,
        number
    ];
    readonly distance: number;
    readonly normal?: readonly [
        number,
        number,
        number
    ];
}
export interface Bounds {
    readonly min: readonly [
        number,
        number,
        number
    ];
    readonly max: readonly [
        number,
        number,
        number
    ];
}
export function boundsOf(list: DisplayList): Bounds | null {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    const take = (p: Float32Array): void => {
        for (let i = 0; i + 2 < p.length; i += 3) {
            for (let k = 0; k < 3; k++) {
                const v = p[i + k];
                if (v < min[k])
                    min[k] = v;
                if (v > max[k])
                    max[k] = v;
            }
        }
    };
    for (const body of list) {
        if (body.faces)
            take(body.faces.positions);
        if (body.edges)
            take(body.edges.positions);
    }
    if (min[0] > max[0])
        return null;
    return { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
}
export function boundingSphere(bounds: Bounds | null): {
    center: [
        number,
        number,
        number
    ];
    radius: number;
} {
    if (!bounds)
        return { center: [0, 0, 0], radius: 1 };
    const c: [
        number,
        number,
        number
    ] = [
        (bounds.min[0] + bounds.max[0]) / 2,
        (bounds.min[1] + bounds.max[1]) / 2,
        (bounds.min[2] + bounds.max[2]) / 2,
    ];
    const r = Math.hypot(bounds.max[0] - c[0], bounds.max[1] - c[1], bounds.max[2] - c[2]);
    return { center: c, radius: r > 0 ? r : 1 };
}
export function checkBody(body: DisplayBody): string[] {
    const out: string[] = [];
    const f = body.faces;
    if (f) {
        const vertices = f.positions.length / 3;
        if (f.positions.length % 3)
            out.push(`${body.id}: face positions are not whole triples`);
        if (f.indices.length % 3)
            out.push(`${body.id}: face indices are not whole triangles`);
        if (f.normals && f.normals.length !== f.positions.length)
            out.push(`${body.id}: a normal per vertex is needed`);
        for (const i of f.indices)
            if (i >= vertices) {
                out.push(`${body.id}: a face index is past the last vertex`);
                break;
            }
        if (f.entity && f.entity.length !== f.indices.length / 3)
            out.push(`${body.id}: a face entity per triangle is needed`);
        if (f.entity && f.faceIds)
            for (const e of f.entity)
                if (e >= f.faceIds.length) {
                    out.push(`${body.id}: a face entity has no id`);
                    break;
                }
    }
    const e = body.edges;
    if (e) {
        const segments = e.positions.length / 6;
        if (e.positions.length % 6)
            out.push(`${body.id}: edge positions are not whole segments`);
        if (e.kinds.length !== segments)
            out.push(`${body.id}: an edge kind per segment is needed`);
        for (const k of e.kinds)
            if (k >= EDGE_KINDS.length) {
                out.push(`${body.id}: an edge kind is unknown`);
                break;
            }
        if (e.entity && e.entity.length !== segments)
            out.push(`${body.id}: an edge entity per segment is needed`);
        if (e.entity && e.edgeIds)
            for (const i of e.entity)
                if (i >= e.edgeIds.length) {
                    out.push(`${body.id}: an edge entity has no id`);
                    break;
                }
    }
    return out;
}
