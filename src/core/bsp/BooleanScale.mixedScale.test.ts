/**
 * Mixed scale: a 0.1 mm
 * detail and a 1 km site in one model, their Booleans run inside one
 * another or one after another. Each Boolean's band and weld come from its
 * own operands' extent and coordinate floor, never from a
 * Boolean that happens to be running around it. `BooleanScale.ts` held the
 * band in module globals (`factor`, `scoped`), and a nested Boolean kept
 * the outer one's scale: a site Boolean run inside a detail's got the
 * detail's band, under the resolution of its own coordinates, and came out
 * open.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { toleranceContext } from '../ToleranceContext';
import { meshDifference, meshUnion } from './MeshBoolean';
import { booleanChord, withBooleanScale, withOperandWeld } from './BooleanScale';

function box(min: Vector3, size: number, lo = [0, 0, 0], hi = [1, 1, 1]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, {
        min: new Vector3(...lo).multiplyScalar(size).add(min),
        max: new Vector3(...hi).multiplyScalar(size).add(min),
    });
    return m;
}

/** A 0.1 mm detail at the origin, in meters. */
const detail = () => [box(new Vector3(), 1e-4), box(new Vector3(), 1e-4, [0.3, 0.3, 0.5], [1.3, 1.31, 1.7])] as const;
/** A 1 km site block at a projected northing of 3e7 m, and a 10 m cut into it. */
const site = () => {
    const o = new Vector3(2.1e7, 3e7, 3e5);
    return [box(o, 1000), box(o.clone().addScalar(995), 10)] as const;
};

/** A 1 mm part at a northing of 3e7 m and a 17-sided tilted prism through it (as `MeshBoolean.farFromOrigin.test.ts`). */
const farPart = () => {
    const o = new Vector3(2.1e7, 3e7, 3e5);
    const s = 1e-3;
    const n = new Vector3(0.3, 0.2, 1).normalize();
    const u = new Vector3(1, 0, -0.3).normalize();
    const w = n.clone().cross(u);
    const c = new Vector3(0.5, 0.45, 0.6).multiplyScalar(s).add(o);
    const pts = Array.from({ length: 17 }, (_, k) => {
        const t = (2 * Math.PI * k) / 17;
        return c.clone().addScaledVector(u, 0.31 * s * Math.cos(t)).addScaledVector(w, 0.31 * s * Math.sin(t));
    });
    const prism = new HalfEdgeMesh();
    addPolygonPrismShell(prism, pts, 0.9 * s);
    return [box(o, s), prism] as const;
};

const closed = (r: ReturnType<typeof meshUnion>): string[] =>
    r.ok ? validateMesh(r.mesh, '+1', { expectClosed: true }) : [`refused: ${r.detail}`];

describe('Booleans at mixed scale keep their own band', () => {
    it('each scale alone: the detail and the site both cut closed', () => {
        const [da, db] = detail();
        const [sa, sb] = site();
        expect(closed(meshDifference(da, db))).toEqual([]);
        expect(closed(meshDifference(sa, sb))).toEqual([]);
    });

    it('a site Boolean run inside a detail Boolean gets the site band, and cuts closed', () => {
        const [da, db] = detail();
        const [sa, sb] = site();
        const inner = { band: 0, errors: [] as string[] };
        withBooleanScale([da, db], () => {
            const r = meshDifference(sa, sb);
            inner.errors = closed(r);
            inner.band = withBooleanScale([sa, sb], booleanChord);
        });
        expect(inner.errors).toEqual([]);
        expect(inner.band).toBe(withBooleanScale([sa, sb], booleanChord));
    });

    it('a part at site coordinates cut inside a detail Boolean keeps its coordinates\' band, and cuts closed', () => {
        const [da, db] = detail();
        const [pa, pb] = farPart();
        expect(closed(meshDifference(pa, pb))).toEqual([]);
        let errors: string[] = [];
        withBooleanScale([da, db], () => { errors = closed(meshDifference(pa, pb)); });
        expect(errors).toEqual([]);
    });

    it('a detail Boolean run inside a site Boolean gets the detail band', () => {
        const [da, db] = detail();
        const [sa, sb] = site();
        const own = withBooleanScale([da, db], booleanChord);
        let seen = 0;
        let errors: string[] = [];
        withBooleanScale([sa, sb], () => {
            seen = withBooleanScale([da, db], booleanChord);
            errors = closed(meshUnion(da, db));
        });
        expect(seen).toBe(own);
        expect(errors).toEqual([]);
    });

    it('interleaved: the band after a nested Boolean is the outer one again', () => {
        const [da, db] = detail();
        const [sa, sb] = site();
        const bands: number[] = [];
        withBooleanScale([da, db], () => {
            bands.push(booleanChord());
            withBooleanScale([sa, sb], () => bands.push(booleanChord()));
            bands.push(booleanChord());
        });
        bands.push(booleanChord());
        expect(bands[0]).toBe(bands[2]);
        expect(bands[1]).toBeGreaterThan(1e3 * bands[0]);
        expect(bands[3]).toBe(1e-6);
    });

    it('a nested operand weld is sized to its own operands, and the outer one comes back', () => {
        const [da, db] = detail();
        const [sa, sb] = site();
        expect(toleranceContext.linearSet).toBe(false);
        const welds: number[] = [];
        withOperandWeld([sa, sb], () => {
            welds.push(toleranceContext.linear);
            withOperandWeld([da, db], () => welds.push(toleranceContext.linear));
            welds.push(toleranceContext.linear);
        });
        expect(toleranceContext.linearSet).toBe(false);
        expect(welds[0]).toBe(welds[2]);
        expect(welds[1]).toBeLessThan(welds[0] * 1e-3);
    });

    it('an operation\'s weld is the call\'s: an empty Context armed for operand-first stays armed, and its weld unset', () => {
        const [sa, sb] = site();
        toleranceContext.armOperandFirst(1e-6);
        try {
            expect(toleranceContext.operandFirstArmed).toBe(true);
            let inside = 0;
            withOperandWeld([sa, sb], () => { inside = toleranceContext.linear; });
            expect(inside).toBeGreaterThan(1e-4);
            expect(closed(meshDifference(sa, sb))).toEqual([]);
            expect(toleranceContext.linearSet).toBe(false);
            expect(toleranceContext.operandFirstArmed).toBe(true);
        } finally {
            toleranceContext.resetLinear();
        }
    });
});
