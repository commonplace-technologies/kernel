/**
 * A curved face's triangles never fold back over the flat face across its rim.
 *
 * Found by the STL round-trip property (tests/core/tests/fuzz/format-round-trip): a box cut by a cylinder at 45°
 * was written with one cylinder triangle of three rim samples (an ear cut off by the ear-clipping triangulation)
 * lying flat in the box face's plane. That is a zero-volume fold: the cylinder runs from the rim back to the
 * chord, and the reader, joining the file's triangles into faces, rightly takes the chord for the edge, so the
 * rim's middle sample was lost when the file was read and written again
 * (https://github.com/commonplace-technologies/kernel/issues/583).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { Vector3 } from '@commonplace-technologies/kernel/step-support';
import { loadKernel } from '@commonplace-technologies/kernel/step-support';
import { readStl, writeStl } from './stlApi';
import { build } from '../../../tests/core/tests/fuzz/step-round-trip/stepCases.testutil';
import { modelOf } from '../../kernel/src/core/Model';

/** Triangles in an STL file, binary or ASCII. */
const trianglesIn = (bytes: Uint8Array): number => (new TextDecoder().decode(bytes.slice(0, 6)) === 'solid '
    ? new TextDecoder().decode(bytes).match(/facet normal/g)?.length ?? 0
    : new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true));

/** Each corner of a binary STL's triangles, as written. */
function cornersOf(bytes: Uint8Array): Set<string> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = new Set<string>();
    for (let t = 0; t < view.getUint32(80, true); t++) {
        for (let k = 0; k < 3; k++) out.add([0, 1, 2].map((i) => view.getFloat32(84 + 50 * t + 12 + 12 * k + 4 * i, true)).join(','));
    }
    return out;
}

describe('writeStl: rims of curved faces', () => {
    beforeAll(async () => { await loadKernel(); });

    it('writes a cylinder cut slantwise through a box with no fold at its rim, so the file reads back with every corner', async () => {
        const mesh = await build({
            tool: 'cylinder', op: 'subtract', axis: new Vector3(-Math.SQRT1_2, Math.SQRT1_2, 0), radius: 0.161, offset: [-0.15, 0],
            place: { axis: new Vector3(1, 0, 0), angle: 0, at: [0, 0, 0], scale: 1, mirror: false },
            units: 'm', move: { axis: new Vector3(0, 0, 1), angle: 0, at: [0, 0, 0] },
        });
        if (!mesh) throw new Error('the Boolean refused the case');
        const first = writeStl([{ model: modelOf(mesh) }], { units: 'm' });
        const read = await readStl(first.bytes, { units: 'm', fit: false });
        if (!read.ok) throw new Error(read.error.message);
        const again = writeStl(read.bodies.map((b) => ({ model: b.model, matrix: read.placements.find((p) => p.bodyId === b.id)?.matrix })), { units: 'm' });
        const before = cornersOf(first.bytes), after = cornersOf(again.bytes);
        expect([...before].filter((c) => !after.has(c))).toEqual([]);
        expect(trianglesIn(again.bytes)).toBe(trianglesIn(first.bytes));
    });
});
