/**
 * An object met again in one key is written as where it was first written,
 * so a surface shared by every edge on it counts once against the key's
 * length, and two keys are the same list only where the values are.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { KeyWriter } from './FaceContentKey';

const net = (n: number, z = 0) => ({ controls: Array.from({ length: n }, (_, i) => new Vector3(i, 0, z)), weights: Array.from({ length: n }, () => 1) });
const keyOf = (...values: unknown[]) => { const w = new KeyWriter(); for (const v of values) w.value(v); return w; };

describe('KeyWriter', () => {
    it('keeps the key of a face whose many edges share one large net', () => {
        const shared = net(3228);
        const edges = Array.from({ length: 200 }, (_, i) => ({ type: 'patch-intersection', at: i, surface: shared }));
        const w = keyOf(...edges);
        expect(w.ok).toBe(true);
        expect(w.out.length).toBeLessThan(20_000);
    });

    it('tells apart keys that differ in which object comes again', () => {
        const a = net(20), b = net(20, 1);
        expect(keyOf(a, b, a).out).not.toEqual(keyOf(a, b, b).out);
    });

    it('reads the values, not the objects: equal values shared the same way give the same key', () => {
        const a = net(20), b = net(20);
        expect(keyOf(a, a).out).toEqual(keyOf(b, b).out);
        expect(keyOf(a, a).out).not.toEqual(keyOf(net(20, 1), net(20, 1)).out);
    });
});
