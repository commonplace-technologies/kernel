import { it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readStep } from '../core/io/generated-import/readers/stepReader';
import { runOracle, newellNormal } from '../core/io/generated-import/oracle';
it('o', () => {
  const b = new Uint8Array(readFileSync(`${process.env.HOME}/.cache/modeler-corpus/abc-0007/00072680.step`));
  const r = readStep(b) as any;
  process.stderr.write(`\nkeys=${Object.keys(r)} stats=${JSON.stringify(r.stats).slice(0,600)}\n`);
  const ir = r.ir;
  for (const d of ir.definitions) process.stderr.write(`\nDEF ${d.id} faces=${d.faces.length} shells=${(d.shells??[]).length} shellFaces=${(d.shells??[]).map((h:any)=>h.faces.length)} lost=${d.fallbackLostFaces}`);
  const rep = runOracle(ir, {}) as any;
  for (const c of rep.checks) if (c.status !== 'pass') process.stderr.write(`\nCHECK ${c.id} ${c.detail}`);
  for (const d of ir.definitions) d.faces.forEach((f: any, k: number) => {
    const n = newellNormal(f.outer); const nl = Math.hypot(...n); const u = n.map((x: number) => x / nl); const c = f.outer[0];
    let m = 0; for (const p of [f.outer, ...(f.holes ?? [])].flat()) m = Math.max(m, Math.abs((p[0]-c[0])*u[0]+(p[1]-c[1])*u[1]+(p[2]-c[2])*u[2]));
    if (m > 1e-6) process.stderr.write(`\nBENT ${d.id}#${k} pts=${f.outer.length} holes=${(f.holes??[]).length} sampled=${!!f.sampled} shellFace=${f.shellFace} bend=${m.toExponential(2)}`);
  });
  process.stderr.write('\n');
}, 600_000);
