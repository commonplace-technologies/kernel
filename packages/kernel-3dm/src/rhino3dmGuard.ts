/**
 * What the reader checks before and while rhino3dm reads a file.
 *
 * rhino3dm runs openNURBS in WebAssembly, synchronously, with memory of its
 * own outside the JavaScript heap. Two guards keep a read within bounds:
 *
 * - {@link damagedChunkAt}: the file's chunks must fit inside the file, and
 *   the records of each table inside their table.
 * - {@link withMemoryCap}: while rhino3dm reads, its memory may not grow past
 *   {@link readMemoryCap}.
 * @module
 */

/** A `.3dm` file's first 24 bytes; the next 8 are its version, in digits. */
const SIGNATURE_LENGTH = 24;
/** Where the first chunk starts: after the signature and the version. */
const FIRST_CHUNK = 32;
/** A typecode with this bit holds its value where a length would be, and no content. */
const TCODE_SHORT = 0x80000000;
/** The high half of a table's typecode (`TCODE_TABLE`); its content is a run of records. */
const TCODE_TABLE = 0x10000000;
/** The archive version from which openNURBS writes 8-byte chunk lengths. */
const EIGHT_BYTE_LENGTHS_FROM = 50;
/** The memory rhino3dm starts with: 256 WebAssembly pages. */
const START_BYTES = 16 * 2 ** 20;
/** The least memory a read may use, whatever the file's size. */
const FLOOR_BYTES = 256 * 2 ** 20;
/**
 * The memory a read may use for each byte of the file, above the start. Of
 * the 160 example files read, the hungriest used 10 bytes for each byte of
 * the file; this allows three times that.
 */
const BYTES_PER_FILE_BYTE = 32;
/** The most a read may use, under WebAssembly's 4 GiB for 32-bit memory. */
const CEILING_BYTES = 2 * 2 ** 30;
/** A WebAssembly memory page. */
const PAGE_BYTES = 65536;

/**
 * The byte where the file's chunks stop fitting together, or `null` when
 * they fit: every chunk ends inside the file, and every record of a table
 * ends inside its table. A file whose version this does not know is left
 * to rhino3dm (`null`).
 * @internal
 */
export function damagedChunkAt(bytes: Uint8Array): number | null {
    if (bytes.length < FIRST_CHUNK) return null;
    const version = Number(String.fromCharCode(...bytes.subarray(SIGNATURE_LENGTH, FIRST_CHUNK)).trim());
    if (!Number.isInteger(version) || version < 1 || (version > 8 && version < EIGHT_BYTE_LENGTHS_FROM)) return null;
    const lengthBytes = version >= EIGHT_BYTE_LENGTHS_FROM ? 8 : 4;
    const header = 4 + lengthBytes;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const lengthAt = (p: number): number => lengthBytes === 8
        ? Number(view.getBigInt64(p + 4, true))
        : view.getInt32(p + 4, true);
    const fits = (start: number, end: number, tables: boolean): number | null => {
        for (let p = start; p < end;) {
            if (p + header > end) return p;
            const typecode = view.getUint32(p, true);
            if ((typecode & TCODE_SHORT) !== 0) { p += header; continue; }
            const length = lengthAt(p);
            if (!(length >= 0) || length > end - p - header) return p;
            if (tables && (typecode & 0xffff0000) === TCODE_TABLE) {
                const inner = fits(p + header, p + header + length, false);
                if (inner !== null) return inner;
            }
            p += header + length;
        }
        return null;
    };
    return fits(FIRST_CHUNK, bytes.length, true);
}

/**
 * The most memory rhino3dm may hold while it reads a file of `fileBytes`
 * bytes: 256 MiB, or 32 bytes for each byte of the file above the 16 MiB it
 * starts with, whichever is more, and never over 2 GiB.
 * @internal
 */
export function readMemoryCap(fileBytes: number): number {
    return Math.min(CEILING_BYTES, Math.max(FLOOR_BYTES, START_BYTES + BYTES_PER_FILE_BYTE * fileBytes));
}

/**
 * Run `read`, which must be synchronous, with WebAssembly memory unable to
 * grow past `cap` bytes; `capped` says whether a growth was refused. Only
 * rhino3dm's WebAssembly runs while `read` does, so the bound holds for it
 * alone, and it is lifted before this returns. The bound is set on the
 * `WebAssembly.Memory` of this realm, which is rhino3dm's wherever a host
 * loads it beside the kernel (a page, a worker, Node); a test runner that
 * runs tests in a realm of their own sees rhino3dm grow unbounded.
 * @internal
 */
export function withMemoryCap<T>(cap: number, read: () => T): { value: T; capped: boolean } {
    const memory = (globalThis as unknown as { WebAssembly: { Memory: { prototype: object } } }).WebAssembly.Memory.prototype;
    const grow = Object.getOwnPropertyDescriptor(memory, 'grow')!;
    let capped = false;
    Object.defineProperty(memory, 'grow', {
        ...grow,
        value(this: { buffer: ArrayBuffer }, pages: number): number {
            if (this.buffer.byteLength + pages * PAGE_BYTES > cap) {
                capped = true;
                throw new RangeError('rhino3dm reached its memory cap');
            }
            return (grow.value as (pages: number) => number).call(this, pages);
        },
    });
    try {
        return { value: read(), capped };
    } finally {
        Object.defineProperty(memory, 'grow', grow);
    }
}
