/**
 * The filled-area record: a fixed set of random drawings (`arbDrawing.ts`,
 * one seed), each drawn through the public draw calls with the
 * postcondition gate on, as a caller gets them, and the area its faces
 * cover compared with the area recorded in `filledArea.record.json`.
 *
 * It finds a closed outline left without a face. The model is valid and
 * the call reports ok, so neither the validator nor the hunt sees it:
 * only the area shows it. Some drawings lose a face by design (a flat
 * section inside a solid), so the check is against the record, not
 * against the area the lines enclose. A drawing whose faces cover less
 * than its record fails the run; one that covers more is reported, and
 * the record is written again by hand to take the gain in.
 *
 * Runs only when `FILLED_AREA` is set (the nightly soak, `npm run
 * fuzz:filled-area`). `FILLED_AREA=write` writes the record; `FILLED_AREA_RANGE=a:b`
 * runs drawings a to b only (and, with `write`, writes only those).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../../../../../packages/kernel/src/core/kernelLoad';
import { loadCurveIntersectionSolver } from '../../../../../packages/kernel/src/core/math/CurveIntersection';
import { loadSurfaceArea } from '../../../../../packages/kernel/src/core/kernelLoaders';
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { computeFaceSurfaceArea } from '../../../../../packages/kernel/src/core/half-edge/FaceArea';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/commands/MeshHistory';
import { setMeshPostconditionGate } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { drawPolyline } from '../../../../../packages/kernel/src/core/verbs/lineVerb';
import { drawArc } from '../../../../../packages/kernel/src/core/verbs/arcVerb';
import { activeMesh } from '../../../../../packages/kernel/src/core/verbs/VerbCore';
import { arbDrawing, type Drawing } from './arbDrawing';

/** The drawings: this many, from this seed. Changing either means writing the record again. */
const SEED = 1410;
const COUNT = 8000;
/** A drawing fails when its faces cover this much less than its record (square units). */
const LOSS = 0.05;
/** Areas are recorded to this many decimals. */
const DECIMALS = 3;

const RECORD = path.join(__dirname, 'filledArea.record.json');

interface FilledAreaRecord {
    seed: number;
    count: number;
    /** The first 16 hex digits of the SHA-256 of the drawings, so a change to the generator shows. */
    drawings: string;
    /** The area the faces cover, per drawing. */
    areas: number[];
}

const mode = process.env.FILLED_AREA;
const round = (x: number) => Number(x.toFixed(DECIMALS));

/** Draws `drawing` step by step through the public calls and returns the area its faces cover. */
async function filledArea(drawing: Drawing): Promise<number> {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    for (const s of drawing.steps) {
        if (s.op === 'lines') {
            const p = s.points;
            const closed = p.length > 3 && p[0].join() === p[p.length - 1].join();
            await drawPolyline(ctx, { points: closed ? p.slice(0, -1) : p, closed });
        } else {
            await drawArc(ctx, { start: s.start, through: s.through, end: s.end });
        }
    }
    const mesh = activeMesh(ctx);
    let area = 0;
    for (const face of mesh.faces.values()) area += computeFaceSurfaceArea(mesh, face);
    return area;
}

describe.skipIf(!mode)('filled-area record', () => {
    beforeAll(async () => {
        setMeshPostconditionGate(true);
        await loadKernel();
        await loadCurveIntersectionSolver();
        await loadSurfaceArea();
    }, 60_000);

    it('every drawing covers at least the area recorded for it', async () => {
        const drawings = fc.sample(arbDrawing, { seed: SEED, numRuns: COUNT });
        const digest = createHash('sha256').update(JSON.stringify(drawings)).digest('hex').slice(0, 16);
        const [from, to] = (process.env.FILLED_AREA_RANGE ?? `0:${COUNT}`).split(':').map(Number);
        const areas = new Map<number, number>();
        for (let i = from; i < Math.min(to, COUNT); i++) areas.set(i, round(await filledArea(drawings[i])));

        if (mode === 'write') {
            const old: FilledAreaRecord | null = fs.existsSync(RECORD) ? JSON.parse(fs.readFileSync(RECORD, 'utf8')) : null;
            const keep = old && old.drawings === digest ? old.areas : new Array<number>(COUNT).fill(0);
            for (const [i, a] of areas) keep[i] = a;
            const record: FilledAreaRecord = { seed: SEED, count: COUNT, drawings: digest, areas: keep };
            fs.writeFileSync(RECORD, `${JSON.stringify(record)}\n`);
            return;
        }

        const record: FilledAreaRecord = JSON.parse(fs.readFileSync(RECORD, 'utf8'));
        expect(record.drawings, 'the drawings changed: write the record again (FILLED_AREA=write)').toBe(digest);
        const losses: string[] = [];
        let gains = 0;
        for (const [i, a] of areas) {
            const was = record.areas[i];
            if (a < was - LOSS) losses.push(`FILLED_AREA_LOSS drawing ${i}: ${was} -> ${a} ${JSON.stringify(drawings[i])}`);
            else if (a > was + LOSS) gains++;
        }
        // (On stderr: the test run keeps a passing test's console quiet.)
        process.stderr.write(`FILLED_AREA ${areas.size} drawings: ${losses.length} cover less than recorded, ${gains} cover more\n`);
        for (const line of losses) process.stderr.write(`${line}\n`);
        expect(losses.length, 'drawings whose faces cover less than recorded (see FILLED_AREA_LOSS)').toBe(0);
    }, 3_600_000);
});
