/**
 * Kernel bodies written as binary glTF 2.0 (`.glb`): every face's
 * triangles over the kernel's print tessellation, one node and mesh per
 * model, the triangles grouped by material, corners shared within a face
 * and split at its edges, so vertex normals are smooth across a face and
 * sharp where faces meet. glTF fixes meters and Y up; the kernel works in
 * meters with Z up, so the writer turns each corner (x, y, z) to
 * (x, z, -y), a rotation, which keeps every triangle's winding.
 */
import { cssColorToSRGB } from '@commonplace-technologies/kernel/step-support';
import { halfEdgeToMeshGL, type MeshGLGridReport } from '@commonplace-technologies/kernel/step-support';
import { OWN_SIZE_DEVIATION } from '@commonplace-technologies/kernel/step-support';
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import type { PlacedModel } from '@commonplace-technologies/kernel/step-support';
import { placedMesh } from '@commonplace-technologies/kernel/step-support';
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import { gltfWriteLedger } from '@commonplace-technologies/kernel/step-support';

/** @internal */
export interface GltfWriteOptions {
    /** How far a triangle may lie from a curved face, in meters. By default each face's own size sets it, as the kernel draws it. */
    readonly maxDeviation?: number;
    /** The scene's name. */
    readonly name?: string;
    /** Each model's name in the file, in the order the models come; `body1`, `body2`, … for a model given none. */
    readonly names?: readonly string[];
}

/** @internal */
export interface GltfWriteResult {
    /** The file was written. A glTF write always is. */
    readonly ok: true;
    /** The binary glTF (`.glb`) file. */
    readonly bytes: Uint8Array;
    /** What went into the file, what changed on the way out, and what glTF could not hold. */
    readonly ledger: readonly LedgerEntry[];
}

/** The GLB header's and chunks' magic numbers (glTF 2.0 §4.4): `glTF`, `JSON`, `BIN\0`, little-endian. */
const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
/** glTF's component and target codes (WebGL's): float, unsigned int, unsigned short; vertex and index buffers; triangles. */
const FLOAT = 5126;
const UNSIGNED_INT = 5125;
const UNSIGNED_SHORT = 5123;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const TRIANGLES = 4;
/** The largest corner count an unsigned-short index holds. */
const SHORT_INDEX_LIMIT = 0xffff;
/** The color of a face given none: the kernel's light gray, in sRGB. */
const DEFAULT_SRGB = { r: 0.8, g: 0.8, b: 0.8 };

/**
 * An sRGB channel in [0, 1] as the linear value glTF's `baseColorFactor`
 * holds (IEC 61966-2-1's transfer function, inverted).
 */
function linear(c: number): number {
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** A material: its color's 8-bit sRGB channels and whether both sides are drawn. */
interface MaterialKey {
    readonly r: number;
    readonly g: number;
    readonly b: number;
    readonly doubleSided: boolean;
    readonly colored: boolean;
}

/** The triangles of one material in one model: corners (Y up, about the node's origin), normals, indices. */
interface Primitive {
    readonly material: number;
    readonly positions: number[];
    readonly normals: number[];
    readonly indices: number[];
}

/** Whether every half-edge has a face on both sides: a closed model is drawn on its outer side only. */
function closed(mesh: ReturnType<typeof placedMesh>): boolean {
    for (const h of mesh.halfEdges.values()) if (h.face === null || !h.twin || h.twin.face === null) return false;
    return true;
}

/** @internal */
export function writeGltfBodies(bodies: readonly PlacedModel[], options: GltfWriteOptions = {}): GltfWriteResult {
    const deviation = options.maxDeviation ?? OWN_SIZE_DEVIATION;
    const materialIndex = new Map<string, number>();
    const materials: MaterialKey[] = [];
    const materialOf = (key: MaterialKey): number => {
        const k = `${key.colored ? `${key.r},${key.g},${key.b}` : 'default'},${key.doubleSided ? 2 : 1}`;
        let n = materialIndex.get(k);
        if (n === undefined) {
            n = materials.length;
            materials.push(key);
            materialIndex.set(k, n);
        }
        return n;
    };
    const nodes: { name: string; translation: [number, number, number]; primitives: Primitive[] }[] = [];
    let triangles = 0;
    let skippedFaces = 0;
    let coloredFaces = 0;
    bodies.forEach((b, bodyIndex) => {
        // The kernel's print tessellation: every face over one shared sampling of the edges, so two faces meet
        // on the same corners and the file closes where the body does.
        const mesh = placedMesh(b);
        const ids = new Map<string, number>();
        const faceOf: string[] = [''];
        for (const id of mesh.faces.keys()) {
            ids.set(id, faceOf.length);
            faceOf.push(id);
        }
        const report = { gridFaceIds: new Set<string>() } as MeshGLGridReport;
        const soup = halfEdgeToMeshGL(mesh, 0, undefined, ids, report, deviation);
        const pos = report.positions ?? Array.from(soup.vertProperties);
        const triFace = soup.faceID ?? new Uint32Array(soup.triVerts.length / 3);
        const m = b.matrix;
        // A placement that mirrors turns each triangle inside out: its corners are written the other way round, so
        // the file's triangles still run counterclockwise seen from outside.
        const mirrors = m !== undefined && m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]) < 0;
        // Each corner placed and turned Y up: the model's (x, y, z) is the file's (x, z, -y).
        const placed = (v: number): [number, number, number] => {
            const x = pos[3 * v], y = pos[3 * v + 1], z = pos[3 * v + 2];
            const p = m ? [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]] : [x, y, z];
            return [p[0], p[2], -p[1]];
        };
        const byFace = new Map<number, number[][]>();
        const tri = soup.triVerts;
        for (let t = 0; 3 * t < tri.length; t++) {
            const a = tri[3 * t], b1 = tri[3 * t + 1], c = tri[3 * t + 2];
            const list = byFace.get(triFace[t]) ?? [];
            list.push(mirrors ? [a, c, b1] : [a, b1, c]);
            byFace.set(triFace[t], list);
        }
        for (const k of ids.values()) if (!byFace.has(k)) skippedFaces++;
        if (byFace.size === 0) return;
        // The node's origin is the middle of the model's box, so the float32 corners keep their precision far from
        // the world's origin; the translation is written in full.
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        const turned = new Map<number, [number, number, number]>();
        for (const list of byFace.values()) {
            for (const t of list) {
                for (const v of t) {
                    if (turned.has(v)) continue;
                    const p = placed(v);
                    turned.set(v, p);
                    for (let k = 0; k < 3; k++) {
                        lo[k] = Math.min(lo[k], p[k]);
                        hi[k] = Math.max(hi[k], p[k]);
                    }
                }
            }
        }
        const origin: [number, number, number] = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
        const doubleSided = !closed(mesh);
        const primitives = new Map<number, Primitive>();
        for (const [k, list] of byFace) {
            const color = mesh.faces.get(faceOf[k] ?? '')?.color;
            let srgb = DEFAULT_SRGB;
            if (color !== undefined) {
                srgb = cssColorToSRGB(color);
                coloredFaces++;
            }
            const material = materialOf({ r: srgb.r, g: srgb.g, b: srgb.b, doubleSided, colored: color !== undefined });
            let prim = primitives.get(material);
            if (!prim) {
                prim = { material, positions: [], normals: [], indices: [] };
                primitives.set(material, prim);
            }
            // Vertex normals smooth across the face: each corner's is the angle-weighted sum of the face's triangle
            // normals there (Thürmer and Wüthrich's mean weighted by angle), so a curved face shades round and the
            // face's edges stay sharp, its corners being its own.
            const sum = new Map<number, [number, number, number]>();
            for (const t of list) {
                const p = t.map((v) => turned.get(v) as [number, number, number]);
                const ux = p[1][0] - p[0][0], uy = p[1][1] - p[0][1], uz = p[1][2] - p[0][2];
                const vx = p[2][0] - p[0][0], vy = p[2][1] - p[0][1], vz = p[2][2] - p[0][2];
                const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
                const nl = hypot3(nx, ny, nz);
                if (nl === 0) continue;
                for (let j = 0; j < 3; j++) {
                    const o = p[j], q = p[(j + 1) % 3], r = p[(j + 2) % 3];
                    const ax = q[0] - o[0], ay = q[1] - o[1], az = q[2] - o[2];
                    const bx = r[0] - o[0], by = r[1] - o[1], bz = r[2] - o[2];
                    const la = hypot3(ax, ay, az), lb = hypot3(bx, by, bz);
                    if (la === 0 || lb === 0) continue;
                    const cos = Math.max(-1, Math.min(1, (ax * bx + ay * by + az * bz) / (la * lb)));
                    const w = Math.acos(cos) / nl;
                    const s = sum.get(t[j]) ?? [0, 0, 0];
                    s[0] += nx * w; s[1] += ny * w; s[2] += nz * w;
                    sum.set(t[j], s);
                }
            }
            const local = new Map<number, number>();
            const corner = (v: number): number => {
                let n = local.get(v);
                if (n === undefined) {
                    const p = turned.get(v) as [number, number, number];
                    const s = sum.get(v) ?? [0, 0, 0];
                    const l = hypot3(s[0], s[1], s[2]);
                    n = prim.positions.length / 3;
                    prim.positions.push(p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]);
                    // A corner that only degenerate triangles touch has no normal of its own; it points up.
                    if (l > 0) prim.normals.push(s[0] / l, s[1] / l, s[2] / l);
                    else prim.normals.push(0, 1, 0);
                    local.set(v, n);
                }
                return n;
            };
            for (const t of list) {
                prim.indices.push(corner(t[0]), corner(t[1]), corner(t[2]));
                triangles++;
            }
        }
        nodes.push({ name: options.names?.[bodyIndex] ?? `body${bodyIndex + 1}`, translation: origin, primitives: [...primitives.values()] });
    });
    const bytes = glb(nodes, materials, options.name ?? 'Commonplace kernel');
    return { ok: true, bytes, ledger: gltfWriteLedger(triangles, skippedFaces, coloredFaces) };
}

/** The GLB file: the JSON chunk, then the binary chunk holding every accessor's data, each 4-byte aligned. */
function glb(nodes: readonly { name: string; translation: [number, number, number]; primitives: Primitive[] }[], materials: readonly MaterialKey[], sceneName: string): Uint8Array {
    const chunks: Uint8Array[] = [];
    let binLength = 0;
    const bufferViews: Record<string, unknown>[] = [];
    const accessors: Record<string, unknown>[] = [];
    const add = (data: Uint8Array, target: number): number => {
        bufferViews.push({ buffer: 0, byteOffset: binLength, byteLength: data.byteLength, target });
        chunks.push(data);
        binLength += data.byteLength;
        const pad = (4 - (binLength % 4)) % 4;
        if (pad > 0) {
            chunks.push(new Uint8Array(pad));
            binLength += pad;
        }
        return bufferViews.length - 1;
    };
    const vec3 = (values: readonly number[]): number => {
        const data = new Float32Array(values);
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < data.length; i++) {
            min[i % 3] = Math.min(min[i % 3], data[i]);
            max[i % 3] = Math.max(max[i % 3], data[i]);
        }
        const view = add(new Uint8Array(data.buffer), ARRAY_BUFFER);
        accessors.push({ bufferView: view, componentType: FLOAT, count: data.length / 3, type: 'VEC3', min, max });
        return accessors.length - 1;
    };
    const scalars = (values: readonly number[], vertexCount: number): number => {
        const short = vertexCount <= SHORT_INDEX_LIMIT;
        const data = short ? new Uint16Array(values) : new Uint32Array(values);
        const view = add(new Uint8Array(data.buffer), ELEMENT_ARRAY_BUFFER);
        accessors.push({ bufferView: view, componentType: short ? UNSIGNED_SHORT : UNSIGNED_INT, count: data.length, type: 'SCALAR' });
        return accessors.length - 1;
    };
    const meshes = nodes.map((n) => ({
        name: n.name,
        primitives: n.primitives.map((p) => ({
            attributes: { POSITION: vec3(p.positions), NORMAL: vec3(p.normals) },
            indices: scalars(p.indices, p.positions.length / 3),
            material: p.material,
            mode: TRIANGLES,
        })),
    }));
    const json: Record<string, unknown> = {
        asset: { version: '2.0', generator: 'Commonplace kernel' },
        scene: 0,
        scenes: [nodes.length > 0 ? { name: sceneName, nodes: nodes.map((_, i) => i) } : { name: sceneName }],
    };
    if (nodes.length > 0) {
        json.nodes = nodes.map((n, i) => ({ name: n.name, mesh: i, translation: n.translation }));
        json.meshes = meshes;
        json.materials = materials.map((k) => ({
            ...(k.colored ? { name: [k.r, k.g, k.b].map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('') } : { name: 'default' }),
            pbrMetallicRoughness: { baseColorFactor: [linear(k.r), linear(k.g), linear(k.b), 1], metallicFactor: 0, roughnessFactor: 1 },
            ...(k.doubleSided ? { doubleSided: true } : {}),
        }));
        json.accessors = accessors;
        json.bufferViews = bufferViews;
        json.buffers = [{ byteLength: binLength }];
    }
    let jsonBytes = new TextEncoder().encode(JSON.stringify(json));
    const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
    if (jsonPad > 0) {
        const padded = new Uint8Array(jsonBytes.byteLength + jsonPad).fill(0x20);
        padded.set(jsonBytes);
        jsonBytes = padded;
    }
    const total = 12 + 8 + jsonBytes.byteLength + (binLength > 0 ? 8 + binLength : 0);
    const out = new Uint8Array(total);
    const view = new DataView(out.buffer);
    view.setUint32(0, GLB_MAGIC, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, total, true);
    view.setUint32(12, jsonBytes.byteLength, true);
    view.setUint32(16, CHUNK_JSON, true);
    out.set(jsonBytes, 20);
    if (binLength > 0) {
        let at = 20 + jsonBytes.byteLength;
        view.setUint32(at, binLength, true);
        view.setUint32(at + 4, CHUNK_BIN, true);
        at += 8;
        for (const c of chunks) {
            out.set(c, at);
            at += c.byteLength;
        }
    }
    return out;
}
