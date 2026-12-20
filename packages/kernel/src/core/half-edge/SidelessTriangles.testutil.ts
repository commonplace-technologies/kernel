/**
 * Face buffers compared without the side each triangle faces.
 *
 * The viewport fill winds every triangle to its face's own side
 * (`ViewportFill.emitViewportFace`): the flat fill to the face's normal,
 * a surface fill round its face's loops. The frozen pre-change fills the
 * contract tests hold the viewport equal to wound some faces the
 * other way, so those tests compare the triangles, in order, as point
 * sets with their normals' lines, and leave which side each faces to
 * `ViewportFill.orientation.test.ts`. Exact doubles.
 * @internal
 */

/** One key per triangle: its three corners (position, and the normal's line) sorted. Exact doubles. */
export function sidelessTriangles(positions: ArrayLike<number>, normals: ArrayLike<number>): string[] {
    const out: string[] = [];
    for (let i = 0; i + 8 < positions.length; i += 9) {
        const corners: string[] = [];
        for (let k = 0; k < 9; k += 3) {
            let nx = normals[i + k], ny = normals[i + k + 1], nz = normals[i + k + 2];
            const lead = nx !== 0 ? nx : ny !== 0 ? ny : nz;
            if (lead < 0) { nx = -nx; ny = -ny; nz = -nz; }
            corners.push(`${positions[i + k]},${positions[i + k + 1]},${positions[i + k + 2]}|${nx + 0},${ny + 0},${nz + 0}`);
        }
        out.push(corners.sort().join(' '));
    }
    return out;
}

/** The drag map's entries with each face slot read as its triangle (`slot / 3`).
 * @internal */
export function sidelessSlots(m: ReadonlyMap<string, ReadonlyArray<{ type: string; index: number }>>): string[] {
    return [...m].flatMap(([id, es]) => es.map((e) => `${id}:${e.type}:${e.type === 'face' ? Math.floor(e.index / 3) : e.index}`)).sort();
}
