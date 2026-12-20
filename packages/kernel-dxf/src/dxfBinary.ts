/**
 * Binary DXF, read as the ASCII DXF it encodes. A binary DXF is the same
 * stream of group codes and values, packed: after a 22-byte sentinel, each
 * group code is one byte (R12 and earlier, 255 escaping to a two-byte
 * code) or two bytes little-endian (R13 and later), and each value is
 * stored by its code's type: doubles in 8 bytes, 16-, 32- and 64-bit
 * integers, codes 290–299 in one byte, 310–319 and 1004 as a length byte
 * and that many bytes, everything else as a zero-terminated string
 * (AutoCAD DXF Reference, "Binary DXF Files" and "Group Code Value
 * Types"). Writing it out as text keeps one reader for both forms.
 * Ported from Commonplace Drafter's reader.
 * @internal
 */

import { say, sentences } from '@commonplace-technologies/kernel/step-support';

/**
 * The bytes a binary DXF file starts with.
 * @internal
 */
const BINARY_DXF_SENTINEL = 'AutoCAD Binary DXF\r\n\x1a\0';

/**
 * True when `bytes` start with the binary DXF sentinel.
 * @internal
 */
export function isBinaryDxf(bytes: Uint8Array): boolean {
    if (bytes.length < BINARY_DXF_SENTINEL.length) return false;
    for (let i = 0; i < BINARY_DXF_SENTINEL.length; i++) {
        if (bytes[i] !== BINARY_DXF_SENTINEL.charCodeAt(i)) return false;
    }
    return true;
}

type Ranges = ReadonlyArray<readonly [number, number]>;
const inRanges = (code: number, ranges: Ranges) => ranges.some(([lo, hi]) => code >= lo && code <= hi);

const CHUNK: Ranges = [[310, 319], [1004, 1004]];
const BOOL: Ranges = [[290, 299]];
const INT16: Ranges = [[60, 79], [170, 179], [270, 289], [370, 389], [400, 409], [1060, 1070]];
const INT32: Ranges = [[90, 99], [420, 429], [440, 459], [1071, 1071]];
const INT64: Ranges = [[160, 169]];
const DOUBLE: Ranges = [[10, 59], [110, 149], [210, 239], [460, 469], [1010, 1059]];

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0').toUpperCase()).join('');

/**
 * The ASCII DXF a binary DXF encodes, or a message saying why it cannot
 * be read (not binary, or it ends inside a value). Strings are in the
 * drawing's code page (read as Windows-1252) until AutoCAD 2007
 * (`AC1021`), UTF-8 from then on; `$ACADVER` comes first in the header,
 * so the decoder switches when it is read.
 * @internal
 */
export function binaryDxfToText(bytes: Uint8Array): { ok: true; text: string } | { ok: false; message: string } {
    if (!isBinaryDxf(bytes)) return { ok: false, message: sentences(say('unreadable#not-binary-dxf')) };
    const truncated = { ok: false as const, message: sentences(say('unreadable#binary-dxf-truncated')) };
    // The first group, `0 SECTION`, tells the code width: its code's
    // second byte is 0 only when codes take two bytes.
    const start = BINARY_DXF_SENTINEL.length;
    const twoByte = bytes[start] === 0 && bytes[start + 1] === 0;
    let decoder = new TextDecoder('windows-1252');
    let previous = '';
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out: string[] = [];
    let i = start;
    const fits = (n: number) => i + n <= bytes.length;
    while (i < bytes.length) {
        let code: number;
        if (twoByte) {
            if (!fits(2)) return truncated;
            code = view.getUint16(i, true);
            i += 2;
        } else {
            code = bytes[i];
            i += 1;
            if (code === 255) {
                if (!fits(2)) return truncated;
                code = view.getUint16(i, true);
                i += 2;
            }
        }
        let value: string;
        if (inRanges(code, CHUNK)) {
            if (!fits(1) || !fits(1 + bytes[i])) return truncated;
            const n = bytes[i];
            value = hex(bytes.subarray(i + 1, i + 1 + n));
            i += 1 + n;
        } else if (inRanges(code, BOOL)) {
            if (!fits(1)) return truncated;
            value = String(bytes[i]);
            i += 1;
        } else if (inRanges(code, INT16)) {
            if (!fits(2)) return truncated;
            value = String(view.getInt16(i, true));
            i += 2;
        } else if (inRanges(code, INT32)) {
            if (!fits(4)) return truncated;
            value = String(view.getInt32(i, true));
            i += 4;
        } else if (inRanges(code, INT64)) {
            if (!fits(8)) return truncated;
            value = String(view.getBigInt64(i, true));
            i += 8;
        } else if (inRanges(code, DOUBLE)) {
            if (!fits(8)) return truncated;
            // The shortest decimal that reads back as the same double.
            value = String(view.getFloat64(i, true));
            i += 8;
        } else {
            let end = i;
            while (end < bytes.length && bytes[end] !== 0) end++;
            if (end >= bytes.length) return truncated;
            value = decoder.decode(bytes.subarray(i, end));
            i = end + 1;
        }
        if (code === 1 && previous === '$ACADVER' && value >= 'AC1021') decoder = new TextDecoder('utf-8');
        if (code === 9) previous = value;
        out.push(String(code), value);
        if (code === 0 && value === 'EOF') break;
    }
    return { ok: true, text: out.join('\n') + '\n' };
}
