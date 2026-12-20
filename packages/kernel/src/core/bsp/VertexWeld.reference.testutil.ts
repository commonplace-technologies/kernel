/**
 * The vertex weld as it was keyed before: by decimal strings. Kept as the
 * reference the number-keyed weld (`VertexWeld.ts`) is held to, answer
 * for answer (`VertexWeld.test.ts`).
 */
import type { Vector3 } from '../math/linear';
import type { VertexWeld } from './VertexWeld';

/**
 * @param epsilon Weld tolerance: the grid's cell size, and the distance
 *        within which a vertex joins one in a neighboring cell.
 * @internal
 */
export function createReferenceVertexWeld(epsilon: number): VertexWeld {
    const inv = 1 / epsilon;
    const eps2 = epsilon * epsilon;
    const positions: number[] = [];
    const byCell = new Map<string, number>();
    const byCoordinate = new Map<string, number>();
    // +0 normalizes -0 so it shares a cell with 0.
    const cellKey = (i: number, j: number, k: number): string => `${i + 0}|${j + 0}|${k + 0}`;

    const indexOf = (v: Vector3): number => {
        const exact = `${v.x}|${v.y}|${v.z}`;
        const known = byCoordinate.get(exact);
        if (known !== undefined) return known;

        const ci = Math.round(v.x * inv);
        const cj = Math.round(v.y * inv);
        const ck = Math.round(v.z * inv);
        const own = cellKey(ci, cj, ck);
        let index = byCell.get(own);
        if (index === undefined) {
            let nearest = eps2;
            for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
                if (di === 0 && dj === 0 && dk === 0) continue;
                const other = byCell.get(cellKey(ci + di, cj + dj, ck + dk));
                if (other === undefined) continue;
                const dx = positions[other * 3] - v.x;
                const dy = positions[other * 3 + 1] - v.y;
                const dz = positions[other * 3 + 2] - v.z;
                const d2 = dx * dx + dy * dy + dz * dz;
                if (d2 <= nearest) { nearest = d2; index = other; }
            }
        }
        if (index === undefined) {
            index = positions.length / 3;
            positions.push(v.x, v.y, v.z);
            byCell.set(own, index);
        }
        byCoordinate.set(exact, index);
        return index;
    };

    return { indexOf, positions };
}
