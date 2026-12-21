/**
 * Frame checks for the verb fuzzer: a Boolean must give the same outcome on
 * copies of its operands moved by one rigid motion, and (unite, intersect)
 * with the operands swapped. Split from VerbFuzzer.ts (file-size cap).
 */
import { Matrix4, Quaternion, Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import {
    intersect as combineIntersect,
    move as combineMove,
    subtract as combineSubtract,
    unite as combineUnite,
} from '../../../../../packages/kernel/src/kernel';
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { computeFaceSurfaceArea } from '../../../../../packages/kernel/src/core/half-edge/FaceArea';
import { computeSignedVolume } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { BOOLEAN_VOLUME_BOUND_REL } from '../../../../../packages/kernel/src/core/math/tolerances/halfEdge';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/kernelApi';

/**
 * A Boolean's outcome on copies of its operands: `ok` with the result's
 * kernel volume and engine, or the refusal's code.
 * @internal
 */
export interface FrameOutcome {
    /** `motion` (both operands moved by one rigid motion) or `order` (operands swapped). */
    relation: 'motion' | 'order';
    code: string;
    volume?: number;
    loose?: boolean;
    /** The result left a curved face faceted (`CombineValue.faceted`). */
    faceted?: boolean;
    /**
     * The volume a surface moved by the linear tolerance (1e-6 of the pair's box
     * diagonal) sweeps over both operands' area: a difference inside it is the
     * measure's, not the geometry's.
     */
    band: number;
}

/** A seeded generator (mulberry32), so a sequence's motions replay. */
function frameRandom(seed: number): () => number {
    let t0 = seed >>> 0;
    return () => {
        t0 = (t0 + 0x6d2b79f5) >>> 0;
        let t = t0;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * The Booleans the frame checks rerun.
 * @internal
 */
export const FRAME_VERBS = { unite: combineUnite, subtract: combineSubtract, intersect: combineIntersect } as const;

async function booleanOnCopies(edited: HalfEdgeMesh, other: HalfEdgeMesh, kind: keyof typeof FRAME_VERBS, matrix: Matrix4 | null, relation: FrameOutcome['relation'], band: number): Promise<FrameOutcome> {
    const [x, y] = [edited.clone(), other.clone()];
    if (matrix) {
        for (const m of [x, y]) {
            const moved = await combineMove(meshVerbContext(m), { matrix });
            if (!moved.ok) return { relation, code: `move:${moved.error?.code ?? 'unknown'}`, band };
        }
    }
    const r = await FRAME_VERBS[kind](meshVerbContext(x), { other: y });
    if (!r.ok) return { relation, code: r.error?.code ?? 'unknown', band };
    const v = r.value as { engine?: string; faceted?: number } | undefined;
    return { relation, code: 'ok', volume: x.faces.size ? computeSignedVolume(x) : 0, loose: v?.engine === 'bsp' || v?.engine === 'refitted' || (v?.faceted ?? 0) > 0, faceted: (v?.faceted ?? 0) > 0, band };
}

/**
 * The Boolean `kind` of `edited` and `other` on copies: both turned by one
 * random rotation about their common center and shifted by a few box
 * diagonals; and, for unite and intersect, with the operands swapped.
 * @internal
 */
export async function frameChecks(edited: HalfEdgeMesh, other: HalfEdgeMesh, kind: keyof typeof FRAME_VERBS, seed: number): Promise<FrameOutcome[]> {
    const r = frameRandom(seed);
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const m of [edited, other]) for (const v of m.vertices.values()) { lo.min(v.position); hi.max(v.position); }
    const c = lo.clone().add(hi).multiplyScalar(0.5);
    const shift = new Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize().multiplyScalar(3 * hi.distanceTo(lo));
    const q = new Quaternion(r() - 0.5, r() - 0.5, r() - 0.5, r() - 0.5).normalize();
    const matrix = new Matrix4().makeTranslation(c.x + shift.x, c.y + shift.y, c.z + shift.z)
        .multiply(new Matrix4().makeRotationFromQuaternion(q))
        .multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
    let area = 0;
    for (const m of [edited, other]) for (const f of m.faces.values()) area += computeFaceSurfaceArea(m, f);
    const band = 1e-6 * hi.distanceTo(lo) * area;
    const out = [await booleanOnCopies(edited, other, kind, matrix, 'motion', band)];
    if (kind !== 'subtract') out.push(await booleanOnCopies(other, edited, kind, null, 'order', band));
    return out;
}

/**
 * Where a Boolean's outcome (`code`, and `volume` when it committed) and
 * its outcomes on moved or swapped copies disagree: a different refusal,
 * a refusal on one side only, or volumes further apart than 1e-6 of the
 * operands' (1e-3 where either result came from the fallback engine; where
 * either faceted a curved face, the bound the kernel holds its own facets
 * to, `BOOLEAN_VOLUME_BOUND_REL`: a cylinder cut into 64 facets loses
 * 0.16% of its volume, past 1e-3 on its own) and further than the
 * tolerance band.
 * @internal
 */
export function frameBreaks(code: string, volume: number | null, loose: boolean, frames: readonly FrameOutcome[], size: number, faceted = false): string[] {
    const out: string[] = [];
    for (const f of frames) {
        if (f.code.startsWith('move:')) continue;
        if (f.code !== code) { out.push(`${f.relation}: ${code} here, ${f.code} ${f.relation === 'motion' ? 'moved' : 'swapped'}`); continue; }
        if (volume === null || f.volume === undefined) continue;
        const rel = faceted || f.faceted ? BOOLEAN_VOLUME_BOUND_REL : loose || f.loose ? 1e-3 : 1e-6;
        const tol = Math.max(rel * size, f.band);
        if (Math.abs(volume - f.volume) > tol) out.push(`${f.relation}: volume ${volume} here, ${f.volume} ${f.relation === 'motion' ? 'moved' : 'swapped'}${loose !== !!f.loose ? ' (one result from the fallback engine)' : ''}`);
    }
    return out;
}
