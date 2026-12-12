import { ball, combine } from '../../kit';

type P = [number, number, number];

/** A ball of radius 10 with 62 dimples, each a ball of radius 1.2 whose center is 10.6 out toward an icosahedron's vertex, edge midpoint or face center. */
export default async function build() {
    const phi = (1 + Math.sqrt(5)) / 2;
    const v: P[] = [];
    for (const a of [-1, 1]) for (const b of [-phi, phi]) v.push([0, a, b], [a, b, 0], [b, 0, a]);
    const edge = Math.min(...v.slice(1).map((p) => Math.hypot(p[0] - v[0][0], p[1] - v[0][1], p[2] - v[0][2])));
    const near = (p: P, q: P) => Math.abs(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) - edge) < 1e-9;
    const dirs: P[] = [...v];
    for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) if (near(v[i], v[j])) dirs.push([(v[i][0] + v[j][0]) / 2, (v[i][1] + v[j][1]) / 2, (v[i][2] + v[j][2]) / 2]);
    for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) for (let k = j + 1; k < 12; k++) {
        if (near(v[i], v[j]) && near(v[j], v[k]) && near(v[i], v[k])) dirs.push([(v[i][0] + v[j][0] + v[k][0]) / 3, (v[i][1] + v[j][1] + v[k][1]) / 3, (v[i][2] + v[j][2] + v[k][2]) / 3]);
    }
    if (dirs.length !== 62) throw new Error(`${dirs.length} directions`);
    const golf = await ball([0, 0, 0], 10);
    for (const d of dirs) {
        const s = 10.6 / Math.hypot(...d);
        await combine(golf, 'subtract', await ball([d[0] * s, d[1] * s, d[2] * s], 1.2));
    }
    return golf.mesh;
}
