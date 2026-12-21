import { it } from 'vitest';
import fs from 'node:fs';
import { meshVerbContext } from '../../commands/MeshHistory';
import { Vector3 } from '../../math/linear';
import { setMeshPostconditionGate } from '../../commands/MeshPostconditionGate';
import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { validateMesh } from '../../half-edge/MeshValidator';
import { fold, markCrease } from '../../verbs/foldVerb';
import '../../arrangement/ArrangementFaceSync';

const FILE = process.env.BAY ?? '/mnt/project-files/kernel/flex-fold/r6-1x1.json';
const STRAIN = +(process.env.STRAIN ?? '0.03');
const PLAIN = process.env.PLAIN !== '0';
const CONTACT = (process.env.CONTACT ?? 'stop') as 'stop' | 'pass';
const FROM = +(process.env.FROM ?? '10'), TO = +(process.env.TO ?? '180'), BY = +(process.env.BY ?? '10');

it('bay', async () => {
    setMeshPostconditionGate(true);
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const S = 3, n = d.rings;
    const ox = (d.rows - 1) / 2, oy = (d.cols - 1) / 2;
    const triKey = new Set(d.creases.filter((c: any) => c[2] === 'tri').map(([a, b]: number[]) => (a < b ? `${a} ${b}` : `${b} ${a}`)));
    const isTri = (a: number, b: number) => triKey.has(a < b ? `${a} ${b}` : `${b} ${a}`);
    const mesh = new HalfEdgeMesh();
    const vs = d.flat.map(([x, y]: number[]) => mesh.addVertex(new Vector3((x - ox) * S, (y - oy) * S, 0)));
    for (const [a, b] of d.draw) if (!(PLAIN && isTri(a, b))) mesh.makeFaceEdge(vs[a], vs[b]);
    const index = new Map(vs.map((v: any, i: number) => [v.id, i]));
    const halfOf = new Map<string, string>();
    for (const h of mesh.halfEdges.values()) if (h.face && h.twin?.face) halfOf.set(`${index.get(h.twin.vertex.id)} ${index.get(h.vertex.id)}`, h.id);
    const creases = d.creases.filter(([a, b]: number[]) => !(PLAIN && isTri(a, b)));
    const ids = creases.map(([a, b]: number[]) => halfOf.get(`${a} ${b}`)!);
    const ring = (v: number) => { const [x, y] = d.flat[v]; return Math.round(Math.max(Math.abs(x - Math.floor(x + 0.5)), Math.abs(y - Math.floor(y + 0.5))) * 2 * n); };
    const M: string[] = [], V: string[] = [];
    creases.forEach(([a, b, kind]: [number, number, string], i: number) => {
        const r = kind === 'ring' ? ring(a) : kind === 'diag' ? Math.min(ring(a), ring(b)) : 0;
        if (r === 0) return;
        ((n - r) % 2 === 1 ? M : V).push(ids[i]);
    });
    const ctx = meshVerbContext(mesh);
    await markCrease(ctx, { edgeIds: M, kind: 'mountain' }); await markCrease(ctx, { edgeIds: V, kind: 'valley' });
    const t0 = Date.now();
    let lastOk = 0;
    const sched: number[] = process.env.STEPS ? process.env.STEPS.split(',').map(Number) : []; if (!sched.length) for (let deg = FROM; deg <= TO + 1e-9; deg += BY) sched.push(deg);
    for (const deg of sched) {
        const t = Date.now();
        const r: any = await fold(ctx, { faceIds: [...mesh.faces.keys()], progress: deg / 180, allowedStrain: STRAIN, contact: CONTACT as any });
        const P = vs.map((v: any) => [v.position.x, v.position.y, v.position.z]);
        const ext = [0, 1, 2].map((k) => Math.max(...P.map((p: number[]) => p[k])) - Math.min(...P.map((p: number[]) => p[k])));
        const c = [0, 6 * 0].length; void c;
        (await import('../SlideContact')).slipLog(deg, r.ok ? r.value.outcome : JSON.stringify(r).slice(0,300), 'strain', r.ok ? (r.value.strain ?? 0).toFixed(4) : '-', 'ext', ext.map((e) => (e / (S * d.rows)).toFixed(3)).join(' '), Date.now() - t, 'ms', r.ok ? `touching ${r.value.touchingFaceIds?.length ?? 0}` : '');
        if (!r.ok || r.value.outcome !== 'reached') break;
        lastOk = deg;
    }
    console.log('last reached', lastOk, 'total', Date.now() - t0, 'ms valid', JSON.stringify(validateMesh(mesh)).slice(0,80));
}, 1e7);
