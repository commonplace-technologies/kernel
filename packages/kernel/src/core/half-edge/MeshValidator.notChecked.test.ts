/**
 * Validator rules 32 and 36 load lazily (`PinchedLoopsCore.ts`,
 * `CoincidentFacesCore.ts`) and report no problem until they have. A
 * caller that must know the mesh was fully read hears which were not read
 * (`onNotChecked`), and a verb loads both before it runs, so its
 * postcondition check reads them.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { PINCHED_LOOPS_IMPL } from './PinchedLoops';
import { COINCIDENT_FACES_IMPL } from './CoincidentFaces';
import { pinchedLoopsImplOrNull, registerPinchedLoopsImpl, type PinchedLoopsImpl } from './PinchedLoopsCore';
import { coincidentFacesImplOrNull, registerCoincidentFacesImpl, type CoincidentFacesImpl } from './CoincidentFacesCore';
import { meshVerbContext, validate } from '../kernelApi';
import { draw } from '../../kernel/index';
import { modelOf } from '../Model';

function box(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    return m;
}

function notChecked(m: HalfEdgeMesh, opts: { checkPinchedLoops?: boolean; checkCoincidentFaces?: boolean } = {}): number[] {
    const rules: number[] = [];
    expect(validateMesh(m, '+1', { ...opts, onNotChecked: (rule) => rules.push(rule) })).toEqual([]);
    return rules;
}

/** Run `body` with both rules unloaded, then put them back. */
async function unloaded(body: () => Promise<void> | void): Promise<void> {
    try {
        registerPinchedLoopsImpl(null);
        registerCoincidentFacesImpl(null);
        await body();
    } finally {
        registerPinchedLoopsImpl(PINCHED_LOOPS_IMPL as PinchedLoopsImpl);
        registerCoincidentFacesImpl(COINCIDENT_FACES_IMPL as CoincidentFacesImpl);
    }
}

describe('validator rules 32 and 36 before they load', () => {
    it('say which rules were not read', async () => {
        await unloaded(() => {
            expect(notChecked(box())).toEqual([32, 36]);
            // A rule the caller turned off is not "not checked".
            expect(notChecked(box(), { checkPinchedLoops: false, checkCoincidentFaces: false })).toEqual([]);
        });
    });

    it('are listed by the public validate() as unchecked, and it is not ok', async () => {
        await unloaded(() => {
            const r = validate(modelOf(box()));
            expect(r.problems).toEqual([]);
            expect(r.unchecked).toEqual([
                'Pinched faces were not checked because that check had not loaded. Await loadKernel(), then call validate() again.',
                'Faces lying on each other in one shell were not checked because that check had not loaded. Await loadKernel(), then call validate() again.',
            ]);
            expect(r.ok).toBe(false);
        });
        expect(validate(modelOf(box()))).toEqual({ ok: true, problems: [], unchecked: [] });
    });

    it('say nothing once loaded', () => {
        expect(notChecked(box())).toEqual([]);
    });

    it('are loaded by a verb before its step runs', async () => {
        await unloaded(async () => {
            const result = await draw.cuboid(meshVerbContext(new HalfEdgeMesh()), {
                base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] },
                height: 1,
            });
            expect(result.ok).toBe(true);
            expect(pinchedLoopsImplOrNull()).not.toBeNull();
            expect(coincidentFacesImplOrNull()).not.toBeNull();
        });
    });
});
