/** The model and the parts as the testbed's view draws them (`MeshDrawing`). */
import type { MeshDrawing } from '../testbed/protocol';
import type { Result } from './core/pipeline';
import type { V3 } from './core/vec';

interface Builder {
    positions: number[]; normals: number[]; faceIds: string[]; faceStarts: number[];
    edgeIds: string[]; edgeKinds: number[]; edgeStarts: number[]; edgePoints: number[];
}
const start = (): Builder => ({ positions: [], normals: [], faceIds: [], faceStarts: [0], edgeIds: [], edgeKinds: [], edgeStarts: [0], edgePoints: [] });

function triangle(b: Builder, a: V3, c: V3, d: V3): void {
    const u = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    b.positions.push(...a, ...c, ...d);
    for (let k = 0; k < 3; k++) b.normals.push(n[0] / l, n[1] / l, n[2] / l);
}
function edge(b: Builder, id: string, kind: number, pts: V3[]): void {
    b.edgeIds.push(id); b.edgeKinds.push(kind);
    for (const p of pts) b.edgePoints.push(...p);
    b.edgeStarts.push(b.edgePoints.length / 3);
}
function finish(b: Builder, label: string, summary: string): MeshDrawing {
    return {
        label, summary,
        positions: Float32Array.from(b.positions), normals: Float32Array.from(b.normals),
        faceIds: b.faceIds, faceStarts: Uint32Array.from(b.faceStarts),
        edgeIds: b.edgeIds, edgeKinds: Uint8Array.from(b.edgeKinds), edgeStarts: Uint32Array.from(b.edgeStarts), edgePoints: Float32Array.from(b.edgePoints),
        vertexIds: [], vertexPositions: new Float32Array(0),
    };
}

/** The model, one face per region, inked along the region borders and the cuts made to open them. */
export function modelDrawing(r: Result): MeshDrawing {
    const { top, regions } = r;
    const m = top.mesh;
    const p = (v: number): V3 => [m.pos[3 * v], m.pos[3 * v + 1], m.pos[3 * v + 2]];
    const b = start();
    const byRegion: number[][] = Array.from({ length: regions.count }, () => []);
    for (let t = 0; t < top.nT; t++) byRegion[regions.of[t]].push(t);
    byRegion.forEach((tris, ri) => {
        for (const t of tris) triangle(b, p(m.tri[3 * t]), p(m.tri[3 * t + 1]), p(m.tri[3 * t + 2]));
        b.faceIds.push(`part ${ri + 1}`); b.faceStarts.push(b.positions.length / 3);
    });
    for (let h = 0; h < 3 * top.nT; h++) {
        const tw = top.twin[h];
        const t = Math.floor(h / 3);
        if (tw >= 0 && (regions.of[Math.floor(tw / 3)] === regions.of[t] || tw < h)) continue;
        edge(b, `border ${h}`, 0, [p(m.tri[h]), p(m.tri[3 * t + ((h % 3) + 1) % 3])]);
    }
    for (const o of r.outlines.regions) o.cuts.forEach(([a, c], i) => edge(b, `cut ${o.region}.${i}`, 0, [p(a), p(c)]));
    return finish(b, 'Model', `${top.nT} triangles in ${regions.count} regions`);
}

/** The parts as they will build: each part's triangles, its outline inked, its bends dashed (valley) or dash-dotted (mountain). */
export function partsDrawing(r: Result, minFoldDeg: number): MeshDrawing {
    const b = start();
    const minFold = (minFoldDeg * Math.PI) / 180;
    r.parts.forEach((part, i) => {
        if (!part.patch) return;
        const pts = part.outline.points.map((q) => q.p);
        for (const [a, c, d] of part.patch.triangles) {
            if (part.patch.sense > 0) triangle(b, pts[a], pts[c], pts[d]); else triangle(b, pts[a], pts[d], pts[c]);
        }
        b.faceIds.push(`part ${i + 1}`); b.faceStarts.push(b.positions.length / 3);
        edge(b, `outline ${i + 1}`, 0, [...pts, pts[0]]);
        for (const f of part.folds) if (Math.abs(f.angle) > minFold) edge(b, `bend ${i + 1}.${f.a}-${f.b}`, f.angle > 0 ? 2 : 3, [pts[f.a], pts[f.b]]);
    });
    return finish(b, 'Parts', `${r.drawn.length} parts`);
}
