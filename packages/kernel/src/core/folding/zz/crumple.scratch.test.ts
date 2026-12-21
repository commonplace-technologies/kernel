import { it } from 'vitest';
import fs from 'node:fs';
import { meshVerbContext } from '../../commands/MeshHistory';
import { Vector3 } from '../../math/linear';
import { setMeshPostconditionGate } from '../../commands/MeshPostconditionGate';
import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { fold } from '../../verbs/foldVerb';
import { kernelQuery } from '../../half-edge/KernelQuery';
import { activeMesh } from '../../verbs/VerbCore';
import { readFoldSheet } from '../FoldSheet';
import { PanelContact } from '../PanelContact';
import { validateMesh } from '../../half-edge/MeshValidator';
import { slipLog } from '../SlideContact';
import '../../arrangement/ArrangementFaceSync';
it('crumple', async () => {
    const inPath = process.env.CRUMPLE ?? '/mnt/project-files/kernel/crumpled-paper/stretch-crumple/flex-kb30.json'; const capArg = process.env.STRAIN; const countArg = process.env.COUNT ?? '45';
    const cap = +(capArg ?? 0.05), count = +(countArg ?? 10);
    const d = JSON.parse(fs.readFileSync(inPath, 'utf8')) as { flat: [number, number][]; tris: [number, number, number][]; stages: [number, number, number][][] };
    setMeshPostconditionGate(true);
    const pts = d.flat, tris = d.tris;
    const W = 1, H = 1;
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-12;
    const onSide = (i: number) => { const [x, y] = pts[i]; return near(x, 0) || near(y, 0) || near(x, W) || near(y, H); };
    const around = (i: number) => { const [x, y] = pts[i]; return near(y, 0) ? x : near(x, W) ? W + y : near(y, H) ? 2 * W + H - x : 2 * W + 2 * H - y; };
    const outline = pts.map((_, i) => i).filter(onSide).sort((p, q) => around(p) - around(q));
    const key = (p: number, q: number) => (p < q ? `${p},${q}` : `${q},${p}`);
    const outlineKeys = new Set(outline.map((p, i) => key(p, outline[(i + 1) % outline.length])));
    const mesh = new HalfEdgeMesh();
    const vs = pts.map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    for (let i = 0; i < outline.length; i++) mesh.makeFaceEdge(vs[outline[i]], vs[outline[(i + 1) % outline.length]]);
    const drawn = new Set(outlineKeys), onSheet = new Set(outline), byEdge = new Map<string, number[]>();
    tris.forEach((t, ti) => { for (let k = 0; k < 3; k++) { const e = key(t[k], t[(k + 1) % 3]); byEdge.set(e, [...(byEdge.get(e) ?? []), ti]); } });
    const done = new Uint8Array(tris.length); const queue: number[] = [];
    for (const e of outlineKeys) for (const ti of byEdge.get(e) ?? []) queue.push(ti);
    while (queue.length) {
        const ti = queue.shift()!; if (done[ti]) continue; done[ti] = 1; const t = tris[ti];
        const missing = [0, 1, 2].map((k) => [t[k], t[(k + 1) % 3]] as [number, number]).filter(([p, q]) => !drawn.has(key(p, q)));
        missing.sort((x, y) => Number(onSheet.has(y[0]) && onSheet.has(y[1])) - Number(onSheet.has(x[0]) && onSheet.has(x[1])));
        for (const [p, q] of missing) { const [f, to] = onSheet.has(p) ? [p, q] : [q, p]; mesh.makeFaceEdge(vs[f], vs[to]); drawn.add(key(p, q)); onSheet.add(p); onSheet.add(q); }
        for (let k = 0; k < 3; k++) for (const tj of byEdge.get(key(t[k], t[(k + 1) % 3])) ?? []) if (!done[tj]) queue.push(tj);
    }
    const third = new Map<string, number>();
    for (const t of tris) for (let k = 0; k < 3; k++) third.set(`${t[k]}>${t[(k + 1) % 3]}`, t[(k + 2) % 3]);
    const index = new Map(vs.map((v, i) => [v.id, i]));
    const creases = [...mesh.halfEdges.values()].filter((h) => h.face && h.twin?.face && h.id < h.twin.id);
    const anglesIn = (S: [number, number, number][]) => { const X = S.map((p) => new Vector3(...p)); return creases.map((h) => {
        const p = index.get(h.twin!.vertex.id)!, q = index.get(h.vertex.id)!; const l = third.get(`${p}>${q}`)!, r = third.get(`${q}>${p}`)!;
        const e = X[q].clone().sub(X[p]); const nl = e.clone().cross(X[l].clone().sub(X[p])).normalize(); const nr = X[r].clone().sub(X[p]).cross(e).normalize();
        let deg = (Math.acos(Math.max(-1, Math.min(1, nl.dot(nr)))) * 180) / Math.PI; if (nl.dot(X[r].clone().sub(X[p])) > 0) deg = -deg;
        return { edgeId: h.id, degrees: Math.max(-180, Math.min(180, deg)) }; }); };
    const rmsOf = (S: number[][]) => { const c = [0, 1, 2].map((k) => S.reduce((s, p) => s + p[k], 0) / S.length); return Math.sqrt(S.reduce((s, p) => s + (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2, 0) / S.length); };
    const r = d.stages.map(rmsOf); const pick: number[] = [];
    for (let k = 1; k <= count; k++) { const want = r[0] + ((r[r.length - 1] - r[0]) * k) / count; let best = 0; r.forEach((v, i) => { if (Math.abs(v - want) < Math.abs(r[best] - want)) best = i; }); if (!pick.includes(best)) pick.push(best); }
    const ctx = meshVerbContext(mesh); const faceIds = [...mesh.faces.keys()];
    let last: any; const frames: number[][][] = [];
    for (const i of pick) {
        const t0 = Date.now();
        const res = await fold(ctx, { faceIds, angles: anglesIn(d.stages[i]), whole: true, allowedStrain: cap, contact: (process.env.CONTACT ?? 'stop') as any });
        const P = vs.map((v) => [v.position.x, v.position.y, v.position.z]);
        slipLog('stage', i, 'solver rms', r[i].toFixed(3), res.ok ? res.value!.outcome : 'refused ' + res.error!.code + ' ' + ((res.error as any).touchingFaceIds?.length ?? ''), 'kernel rms', rmsOf(P).toFixed(3), 'strain', res.ok ? (res.value as any).strain?.toFixed(4) : '', Date.now() - t0, 'ms');
        if (res.ok && res.value!.outcome === 'reached') {
            const m = activeMesh(ctx); const q = kernelQuery(m)!; const rd: any = readFoldSheet(q, [...m.faces.keys()]);
            if (rd.ok) { const sh = rd.sheet ?? rd.value ?? rd; const pc = new PanelContact(sh); slipLog('check stage', i, 'penetrates', pc.penetrates(Float64Array.from(sh.positions)), 'through', pc.penetrates(Float64Array.from(sh.positions), undefined, true), 'valid', JSON.stringify(validateMesh(m)).slice(0, 60)); } else slipLog('check read failed', JSON.stringify(rd).slice(0, 100)); last = res.value; frames.push(P); } else { if (res.ok) ctx.commandManager.undo(); if (process.env.STOP_AT_FIRST) break; }
    }
    
    void last; void frames;
}, 1e8);
