/**
 * `healTJunctions`: a triangle whose edge runs straight past samples the
 * face across stops at is fanned through them, so each piece meets that
 * face edge for edge. An open boundary (edges all one way) is left as it is.
 */
import { describe, it, expect } from 'vitest';
import { healTJunctions } from './TJunctionHeal';

/** Directed edges used once with no reverse. */
function lone(tris: readonly number[]): string[] {
    const n = new Map<string, number>();
    for (let t = 0; t < tris.length / 3; t++) for (let k = 0; k < 3; k++) {
        const e = `${tris[3 * t + k]}>${tris[3 * t + (k + 1) % 3]}`;
        n.set(e, (n.get(e) ?? 0) + 1);
    }
    return [...n.keys()].filter((e) => { const [a, b] = e.split('>'); return n.get(e) === 1 && !n.has(`${b}>${a}`); }).sort();
}

describe('healTJunctions', () => {
    //      2
    //   0  4  1     4 is the midpoint of 0–1: the triangle above runs 0→1
    //      3        straight past it, the two below stop at it.
    const positions = [0, 0, 0, 2, 0, 0, 1, 1, 0, 1, -1, 0, 1, 0, 0];

    it('splits the triangle on the long side at the sample across', () => {
        const tris = [0, 1, 2, 1, 4, 3, 4, 0, 3];
        const ids = [7, 8, 8];
        healTJunctions(tris, ids, positions);
        // Only the open rim is left unpaired.
        expect(lone(tris)).toEqual(['0>3', '1>2', '2>0', '3>1']);
        expect(tris.length / 3).toBe(4);
        // Both pieces keep the face of the triangle they came from.
        expect(ids.filter((x) => x === 7).length).toBe(2);
    });

    it('drops the fin a split puts back', () => {
        // A rim 0 → 1 → 2 → 3 that bends at 2 (above the chord 1–3), and 4
        // above it all. Face Q runs past 1 (0 → 2); face P cuts the chord
        // 1–3 and keeps the sliver 1, 3, 2 under it. Fanning Q's triangle
        // through 1 makes 1, 2, 3: P's sliver back to back.
        const pos = [0, 0, 0, 1, 0, 0, 2, 0.1, 0, 3, 0, 0, 1.5, 2, 0];
        const q = [0, 2, 3, 0, 3, 4];
        const p = [1, 3, 2, 4, 3, 1, 4, 1, 0];
        const tris = [...q, ...p];
        const ids = [1, 1, 2, 2, 2];
        healTJunctions(tris, ids, pos);
        // Closed: every directed edge is used once, and its reverse once.
        const n = new Map<string, number>();
        for (let t = 0; t < tris.length / 3; t++) for (let k = 0; k < 3; k++) {
            const e = `${tris[3 * t + k]}>${tris[3 * t + (k + 1) % 3]}`;
            n.set(e, (n.get(e) ?? 0) + 1);
        }
        expect([...n].filter(([e, c]) => { const [a, b] = e.split('>'); return c !== 1 || n.get(`${b}>${a}`) !== 1; })).toEqual([]);
        expect(tris.length / 3).toBe(4);
        expect(ids.length).toBe(4);
    });

    it('leaves an open boundary alone', () => {
        const tris = [0, 1, 2, 0, 3, 1];
        healTJunctions(tris, null, positions);
        expect(tris).toEqual([0, 1, 2, 0, 3, 1]);
    });
});
