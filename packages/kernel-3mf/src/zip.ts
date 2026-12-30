/**
 * A ZIP archive with its entries stored, not compressed: the container a
 * 3MF file is (an Open Packaging Conventions package), written with no
 * dependency. The 3MF core specification lets an entry be stored or
 * deflated; stored keeps the writer synchronous and its bytes the same on
 * every run (each entry dated 1 January 1980, the earliest date ZIP holds).
 */

/** The CRC-32 table (the IEEE 802.3 polynomial, reflected), built on first use. */
let table: Uint32Array | undefined;

/**
 * The CRC-32 of `bytes`, as ZIP checks each entry with it.
 * @internal
 */
export function crc32(bytes: Uint8Array): number {
    if (!table) {
        table = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            table[n] = c >>> 0;
        }
    }
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

/**
 * One file in the archive: its path (no leading slash) and its bytes.
 * @internal
 */
export interface ZipEntry {
    readonly path: string;
    readonly bytes: Uint8Array;
}

/** 1 January 1980 in MS-DOS date form: (year − 1980) << 9 | month << 5 | day. */
const DOS_DATE = (1 << 5) | 1;
/** ZIP's largest size and offset before ZIP64. */
const ZIP32_LIMIT = 0xffffffff;

/**
 * The archive holding `entries`, in their order, each stored. Throws a
 * RangeError past 4 GiB or 65,535 entries, which need ZIP64.
 * @internal
 */
export function storedZip(entries: readonly ZipEntry[]): Uint8Array {
    const encoder = new TextEncoder();
    const names = entries.map((e) => encoder.encode(e.path));
    const crcs = entries.map((e) => crc32(e.bytes));
    let localSize = 0;
    for (let i = 0; i < entries.length; i++) localSize += 30 + names[i].length + entries[i].bytes.length;
    let centralSize = 0;
    for (const n of names) centralSize += 46 + n.length;
    if (entries.length > 0xffff || localSize + centralSize + 22 > ZIP32_LIMIT) {
        throw new RangeError('storedZip: the archive needs ZIP64, which this writer does not write');
    }
    const out = new Uint8Array(localSize + centralSize + 22);
    const view = new DataView(out.buffer);
    const offsets: number[] = [];
    let at = 0;
    entries.forEach((e, i) => {
        offsets.push(at);
        view.setUint32(at, 0x04034b50, true); // local file header
        view.setUint16(at + 4, 20, true); // version needed: 2.0
        view.setUint16(at + 6, 0x0800, true); // flags: names are UTF-8
        view.setUint16(at + 8, 0, true); // method: stored
        view.setUint16(at + 10, 0, true); // time
        view.setUint16(at + 12, DOS_DATE, true);
        view.setUint32(at + 14, crcs[i], true);
        view.setUint32(at + 18, e.bytes.length, true);
        view.setUint32(at + 22, e.bytes.length, true);
        view.setUint16(at + 26, names[i].length, true);
        view.setUint16(at + 28, 0, true);
        out.set(names[i], at + 30);
        out.set(e.bytes, at + 30 + names[i].length);
        at += 30 + names[i].length + e.bytes.length;
    });
    const central = at;
    entries.forEach((e, i) => {
        view.setUint32(at, 0x02014b50, true); // central directory header
        view.setUint16(at + 4, 20, true); // made by: 2.0, MS-DOS
        view.setUint16(at + 6, 20, true);
        view.setUint16(at + 8, 0x0800, true);
        view.setUint16(at + 10, 0, true);
        view.setUint16(at + 12, 0, true);
        view.setUint16(at + 14, DOS_DATE, true);
        view.setUint32(at + 16, crcs[i], true);
        view.setUint32(at + 20, e.bytes.length, true);
        view.setUint32(at + 24, e.bytes.length, true);
        view.setUint16(at + 28, names[i].length, true);
        // extra, comment, disk, internal and external attributes: none
        view.setUint32(at + 42, offsets[i], true);
        out.set(names[i], at + 46);
        at += 46 + names[i].length;
    });
    view.setUint32(at, 0x06054b50, true); // end of central directory
    view.setUint16(at + 8, entries.length, true);
    view.setUint16(at + 10, entries.length, true);
    view.setUint32(at + 12, at - central, true);
    view.setUint32(at + 16, central, true);
    return out;
}
