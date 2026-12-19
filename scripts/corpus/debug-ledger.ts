// Debug only (not for merge): print a STEP case's ledger and bodies.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { readStep } from '@commonplace-technologies/kernel-step';

const [suite, ...ids] = process.argv.slice(2);
for (const id of ids) {
    const file = join(homedir(), '.cache', 'kernel-corpus', suite, `${id}.step`);
    const read = await readStep(new Uint8Array(readFileSync(file)));
    if (!read.ok) { console.log(`@@ ${id} read failed ${read.code}`); continue; }
    console.log(`@@ ${id} bodies=${read.bodies.length} placements=${read.placements.length}`);
    for (const l of read.ledger) console.log(`@@ ${id} ledger ${l.effect} ${l.subject} count=${l.count ?? ''} :: ${String(l.detail).slice(0, 300)}`);
    for (const b of read.bodies) console.log(`@@ ${id} body ${b.id} faces=${b.mesh.faces?.size ?? '?'} open=${(b as { open?: boolean }).open ?? ''}`);
}
