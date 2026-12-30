/**
 * Kernel bodies written as Wavefront OBJ: every face's triangles over the
 * kernel's print tessellation, one group per face, corners shared, vertex
 * normals smooth across each face and sharp at its edges, and face colors
 * as materials in a companion MTL file.
 */
import { cssColorToSRGB } from '@commonplace-technologies/kernel/step-support';
import { halfEdgeToMeshGL, type MeshGLGridReport } from '@commonplace-technologies/kernel/step-support';
import { OWN_SIZE_DEVIATION } from '@commonplace-technologies/kernel/step-support';
import { METERS_PER_UNIT } from '@commonplace-technologies/kernel/step-support';
import type { LengthUnit } from '@commonplace-technologies/kernel/step-support';
import { hypot3 } from '@commonplace-technologies/kernel/step-support';
import type { PlacedModel } from '@commonplace-technologies/kernel/step-support';
import { placedMesh } from '@commonplace-technologies/kernel/step-support';
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import { objWriteLedger } from '@commonplace-technologies/kernel/step-support';

/** @internal */
export interface ObjWriteOptions {
    /** The unit the file's numbers are in; OBJ states none. Meters when left out. */
    readonly units?: LengthUnit;
    /** How far a triangle may lie from a curved face, in `units`. By default each face's own size sets it, as the kernel draws it. */
    readonly maxDeviation?: number;
    /** The name in the file's first comment line. */
    readonly name?: string;
    /** Each model's object name, in the order the models come; `body1`, `body2`, … for a model given none. */
    readonly names?: readonly string[];
    /** The file name the OBJ gives for its materials (`mtllib`), when some face has a color. `materials.mtl` when left out. */
    readonly materialsFile?: string;
}

/** @internal */
export interface ObjWriteResult {
    /** The file was written. An OBJ write always is. */
    readonly ok: true;
    /** The OBJ file. */
    readonly text: string;
    /** The MTL file the OBJ names, one material for each face color; absent when no face has a color. */
    readonly materials?: string;
    /** What went into the file, what changed on the way out, and what OBJ could not hold. */
    readonly ledger: readonly LedgerEntry[];
}

/** A number as the file writes it: the shortest text that reads back as the same double, and never `-0`. */
const num = (x: number): string => (Object.is(x, -0) ? '0' : String(x));

/** A name OBJ reads as one token: no whitespace, no line breaks. */
const token = (s: string): string => s.replace(/\s+/g, '_') || '_';

/** The color's 8-bit sRGB hex digits: the material's name, so faces of one color share one material. */
function hexOf(color: string): { name: string; r: number; g: number; b: number } {
    const c = cssColorToSRGB(color);
    const r = Math.round(c.r * 255), g = Math.round(c.g * 255), b = Math.round(c.b * 255);
    const name = [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
    return { name, r: r / 255, g: g / 255, b: b / 255 };
}

/** @internal */
export function writeObjBodies(bodies: readonly PlacedModel[], options: ObjWriteOptions = {}): ObjWriteResult {
    const unit = options.units ?? 'm';
    const toFile = 1 / METERS_PER_UNIT[unit];
    const deviation = options.maxDeviation !== undefined ? options.maxDeviation / toFile : undefined;
    const materialsFile = options.materialsFile ?? 'materials.mtl';
    const vLines: string[] = [];
    const vnLines: string[] = [];
    const vnIndex = new Map<string, number>();
    const body: string[] = [];
    const materials = new Map<string, { r: number; g: number; b: number }>();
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
        const soup = halfEdgeToMeshGL(mesh, 0, undefined, ids, report, deviation ?? OWN_SIZE_DEVIATION);
        const pos = report.positions ?? Array.from(soup.vertProperties);
        const triFace = soup.faceID ?? new Uint32Array(soup.triVerts.length / 3);
        const m = b.matrix;
        // A placement that mirrors turns each triangle inside out: its corners are written the other way round, so
        // the file's triangles still run counterclockwise seen from outside.
        const mirrors = m !== undefined && m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]) < 0;
        const placed = (v: number): [number, number, number] => {
            const x = pos[3 * v], y = pos[3 * v + 1], z = pos[3 * v + 2];
            if (!m) return [x * toFile, y * toFile, z * toFile];
            return [
                (m[0] * x + m[4] * y + m[8] * z + m[12]) * toFile,
                (m[1] * x + m[5] * y + m[9] * z + m[13]) * toFile,
                (m[2] * x + m[6] * y + m[10] * z + m[14]) * toFile,
            ];
        };
        // Each corner the triangles use, once, numbered in the order first used.
        const vertexNumber = new Map<number, number>();
        const corner = (v: number): number => {
            let n = vertexNumber.get(v);
            if (n === undefined) {
                const p = placed(v);
                vLines.push(`v ${num(p[0])} ${num(p[1])} ${num(p[2])}`);
                n = vLines.length;
                vertexNumber.set(v, n);
            }
            return n;
        };
        // The triangles of each face, in the file's order (corners swapped where the placement mirrors).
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
        body.push(`o ${token(options.names?.[bodyIndex] ?? `body${bodyIndex + 1}`)}`);
        for (const [k, list] of byFace) {
            const faceId = faceOf[k] ?? '';
            const color = mesh.faces.get(faceId)?.color;
            body.push(`g ${token(faceId || `face${k}`)}`);
            if (color !== undefined) {
                const mat = hexOf(color);
                materials.set(mat.name, mat);
                body.push(`usemtl ${mat.name}`);
                coloredFaces++;
            } else if (materials.size > 0) {
                body.push('usemtl default');
            }
            // Vertex normals smooth across the face: each corner's is the angle-weighted sum of the face's triangle
            // normals there (Thürmer and Wüthrich's mean weighted by angle), so a curved face shades round and the
            // face's edges stay sharp.
            const sum = new Map<number, [number, number, number]>();
            const points = list.map((t) => t.map(placed));
            list.forEach((t, i) => {
                const p = points[i];
                const ux = p[1][0] - p[0][0], uy = p[1][1] - p[0][1], uz = p[1][2] - p[0][2];
                const vx = p[2][0] - p[0][0], vy = p[2][1] - p[0][1], vz = p[2][2] - p[0][2];
                const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
                const nl = hypot3(nx, ny, nz);
                if (nl === 0) return;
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
            });
            const normalNumber = (v: number): number => {
                const s = sum.get(v) ?? [0, 0, 0];
                const l = hypot3(s[0], s[1], s[2]) || 1;
                const key = `vn ${num(+(s[0] / l).toFixed(6))} ${num(+(s[1] / l).toFixed(6))} ${num(+(s[2] / l).toFixed(6))}`;
                let n = vnIndex.get(key);
                if (n === undefined) {
                    vnLines.push(key);
                    n = vnLines.length;
                    vnIndex.set(key, n);
                }
                return n;
            };
            for (const t of list) {
                body.push(`f ${t.map((v) => `${corner(v)}//${normalNumber(v)}`).join(' ')}`);
                triangles++;
            }
        }
    });
    const name = (options.name ?? 'Commonplace kernel').replace(/[\r\n]+/g, ' ');
    const head = [`# ${name}`, `# Lengths in ${unit}.`];
    if (materials.size > 0) head.push(`mtllib ${token(materialsFile)}`);
    const text = `${[...head, ...vLines, ...vnLines, ...body].join('\n')}\n`;
    const ledger = objWriteLedger(triangles, skippedFaces, coloredFaces, unit);
    if (materials.size === 0) return { ok: true, text, ledger };
    const mtl = [`# ${name}`];
    for (const [n, c] of materials) mtl.push('', `newmtl ${n}`, `Kd ${num(c.r)} ${num(c.g)} ${num(c.b)}`);
    mtl.push('', 'newmtl default', 'Kd 0.8 0.8 0.8');
    return { ok: true, text, materials: `${mtl.join('\n')}\n`, ledger };
}
