/**
 * Reads a Wavefront OBJ (and an ASCII or binary STL) into a triangle mesh:
 * polygons split as fans, vertices welded where they share a position.
 */
import type { TriMesh } from './mesh';

function weld(points: number[], faces: number[][]): TriMesh {
    const index = new Map<string, number>();
    const remap: number[] = [];
    const pos: number[] = [];
    for (let i = 0; i < points.length / 3; i++) {
        const key = `${points[3 * i]},${points[3 * i + 1]},${points[3 * i + 2]}`;
        let j = index.get(key);
        if (j === undefined) { j = pos.length / 3; index.set(key, j); pos.push(points[3 * i], points[3 * i + 1], points[3 * i + 2]); }
        remap.push(j);
    }
    const tri: number[] = [];
    for (const f of faces) {
        const g = f.map((i) => remap[i]);
        for (let k = 1; k + 1 < g.length; k++) {
            const a = g[0], b = g[k], c = g[k + 1];
            if (a !== b && b !== c && a !== c) tri.push(a, b, c);
        }
    }
    return { pos: Float64Array.from(pos), tri: Uint32Array.from(tri) };
}

export function readObj(text: string): TriMesh {
    const points: number[] = [];
    const faces: number[][] = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (line.startsWith('v ')) {
            const [, x, y, z] = line.split(/\s+/);
            points.push(Number(x), Number(y), Number(z));
        } else if (line.startsWith('f ')) {
            const n = points.length / 3;
            faces.push(line.split(/\s+/).slice(1).map((tok) => {
                const i = parseInt(tok.split('/')[0], 10);
                return i < 0 ? n + i : i - 1;
            }));
        }
    }
    if (faces.length === 0) throw new Error('No faces in the OBJ file.');
    return weld(points, faces);
}

export function readStl(bytes: ArrayBuffer): TriMesh {
    const head = new TextDecoder().decode(bytes.slice(0, Math.min(bytes.byteLength, 512)));
    const view = new DataView(bytes);
    const binaryCount = bytes.byteLength >= 84 ? view.getUint32(80, true) : -1;
    const points: number[] = [];
    const faces: number[][] = [];
    if (head.trimStart().startsWith('solid') && binaryCount * 50 + 84 !== bytes.byteLength) {
        const text = new TextDecoder().decode(bytes);
        for (const m of text.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) points.push(Number(m[1]), Number(m[2]), Number(m[3]));
    } else {
        for (let t = 0; t < binaryCount; t++) {
            const o = 84 + 50 * t + 12;
            for (let k = 0; k < 9; k++) points.push(view.getFloat32(o + 4 * k, true));
        }
    }
    for (let i = 0; i + 2 < points.length / 3; i += 3) faces.push([i, i + 1, i + 2]);
    if (faces.length === 0) throw new Error('No triangles in the STL file.');
    return weld(points, faces);
}

export function readMeshFile(name: string, bytes: ArrayBuffer): TriMesh {
    if (/\.stl$/i.test(name)) return readStl(bytes);
    if (/\.obj$/i.test(name)) return readObj(new TextDecoder().decode(bytes));
    throw new Error('Open an OBJ or STL file.');
}
